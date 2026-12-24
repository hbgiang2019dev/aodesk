//! Telnet and serial (COM) terminals. They run as "local" tabs whose shell is a URL:
//! `telnet://host:port` or `serial://COM3?baud=115200`, so the UI handles them like shells.

use std::io::{Read, Write};
use std::time::Duration;

use tauri::AppHandle;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc::unbounded_channel;

use crate::err;
use crate::terminal::{AppState, TermCmd, finish, log_output};

// ---- Telnet (RFC 854) ----
const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;
const ECHO: u8 = 1;
const SGA: u8 = 3;
const TTYPE: u8 = 24;
const NAWS: u8 = 31;

/// Splits telnet commands out of the byte stream and builds the replies.
#[derive(Default)]
pub struct Telnet {
    state: u8, // 0 data, 1 IAC, 2 option verb, 3 sub-negotiation, 4 IAC inside SB
    verb: u8,
    sb: Vec<u8>,
    pub naws: bool,
}

impl Telnet {
    /// Returns (data for the screen, bytes to send back).
    pub fn feed(&mut self, input: &[u8], cols: u16, rows: u16) -> (Vec<u8>, Vec<u8>) {
        let (mut data, mut reply) = (Vec::new(), Vec::new());
        for &b in input {
            match self.state {
                0 => {
                    if b == IAC {
                        self.state = 1
                    } else {
                        data.push(b)
                    }
                }
                1 => match b {
                    IAC => {
                        data.push(IAC);
                        self.state = 0
                    }
                    DO | DONT | WILL | WONT => {
                        self.verb = b;
                        self.state = 2
                    }
                    SB => {
                        self.sb.clear();
                        self.state = 3
                    }
                    _ => self.state = 0, // NOP, GA, …
                },
                2 => {
                    self.state = 0;
                    match (self.verb, b) {
                        (DO, TTYPE) => reply.extend([IAC, WILL, TTYPE]),
                        (DO, NAWS) => {
                            reply.extend([IAC, WILL, NAWS]);
                            self.naws = true;
                            reply.extend(naws(cols, rows));
                        }
                        (DO, o) => reply.extend([IAC, WONT, o]),
                        (WILL, ECHO) | (WILL, SGA) => reply.extend([IAC, DO, b]),
                        (WILL, o) => reply.extend([IAC, DONT, o]),
                        (DONT, o) => reply.extend([IAC, WONT, o]),
                        (WONT, o) => reply.extend([IAC, DONT, o]),
                        _ => {}
                    }
                }
                3 => {
                    if b == IAC {
                        self.state = 4
                    } else {
                        self.sb.push(b)
                    }
                }
                _ => {
                    if b == SE {
                        self.state = 0;
                        // TTYPE SEND (1) → IS (0) "xterm-256color"
                        if self.sb.first() == Some(&TTYPE) && self.sb.get(1) == Some(&1) {
                            reply.extend([IAC, SB, TTYPE, 0]);
                            reply.extend(b"XTERM-256COLOR");
                            reply.extend([IAC, SE]);
                        }
                    } else {
                        self.sb.push(b);
                        self.state = 3
                    }
                }
            }
        }
        (data, reply)
    }
}

pub fn naws(cols: u16, rows: u16) -> Vec<u8> {
    let mut v = vec![IAC, SB, NAWS];
    for b in [(cols >> 8) as u8, cols as u8, (rows >> 8) as u8, rows as u8] {
        v.push(b);
        if b == IAC {
            v.push(IAC);
        }
    }
    v.extend([IAC, SE]);
    v
}

/// Keyboard input: IAC doubled, a lone CR sent as CR NUL.
pub fn escape_input(d: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(d.len());
    for (i, &b) in d.iter().enumerate() {
        out.push(b);
        if b == IAC {
            out.push(IAC);
        } else if b == b'\r' && d.get(i + 1) != Some(&b'\n') {
            out.push(0);
        }
    }
    out
}

pub fn open_telnet(
    app: AppHandle,
    state: &AppState,
    id: String,
    target: &str,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    let (host, port) = match target.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(']') || h.starts_with('[') => (h.trim_matches(['[', ']']).to_owned(), p.parse::<u16>().map_err(|_| "Port không hợp lệ")?),
        _ => (target.trim_matches(['[', ']']).to_owned(), 23),
    };
    let (tx, mut rx) = unbounded_channel::<TermCmd>();
    state.terms.lock().unwrap().insert(id.clone(), tx);
    tauri::async_runtime::spawn(async move {
        let say = |s: String| {
            let _ = on_data.send(InvokeResponseBody::Raw(s.into_bytes()));
        };
        say(format!("\x1b[36mĐang kết nối telnet tới {host}:{port}…\x1b[0m\r\n"));
        let sock = match tokio::time::timeout(Duration::from_secs(15), tokio::net::TcpStream::connect((host.as_str(), port))).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => {
                say(format!("\x1b[31mKhông kết nối được: {e}\x1b[0m\r\n"));
                return finish(&app, &id, false);
            }
            Err(_) => {
                say("\x1b[31mHết thời gian chờ kết nối\x1b[0m\r\n".into());
                return finish(&app, &id, false);
            }
        };
        let _ = sock.set_nodelay(true);
        let (mut rd, mut wr) = sock.into_split();
        let mut tn = Telnet::default();
        let (mut cols, mut rows) = (cols, rows);
        let mut buf = vec![0u8; 16 * 1024];
        let lost = loop {
            tokio::select! {
                n = rd.read(&mut buf) => match n {
                    Ok(0) | Err(_) => break true,
                    Ok(n) => {
                        let (data, reply) = tn.feed(&buf[..n], cols, rows);
                        if !reply.is_empty() && wr.write_all(&reply).await.is_err() { break true; }
                        if !data.is_empty() {
                            log_output(&app, &id, &data);
                            if on_data.send(InvokeResponseBody::Raw(data)).is_err() { break false; }
                        }
                    }
                },
                cmd = rx.recv() => match cmd {
                    Some(TermCmd::Data(d)) => { if wr.write_all(&escape_input(&d)).await.is_err() { break true; } }
                    Some(TermCmd::Resize { cols: c, rows: r }) => {
                        cols = c as u16; rows = r as u16;
                        if tn.naws { let _ = wr.write_all(&naws(cols, rows)).await; }
                    }
                    Some(TermCmd::Close) | None => break false,
                },
            }
        };
        if lost {
            let _ = on_data.send(InvokeResponseBody::Raw(b"\r\n\x1b[33m[Telnet: server \xc4\x91\xc3\xa3 \xc4\x91\xc3\xb3ng k\xe1\xba\xbft n\xe1\xbb\x91i]\x1b[0m\r\n".to_vec()));
        }
        finish(&app, &id, false);
    });
    Ok(())
}

// ---- Serial ----

/// `COM3?baud=115200&data=8&parity=n&stop=1`
pub fn open_serial(app: AppHandle, state: &AppState, id: String, spec: &str, on_data: Channel<InvokeResponseBody>) -> Result<(), String> {
    let (name, query) = spec.split_once('?').unwrap_or((spec, ""));
    let mut baud = 115200u32;
    let mut builder_parity = serialport::Parity::None;
    let mut bits = serialport::DataBits::Eight;
    let mut stop = serialport::StopBits::One;
    let mut flow = serialport::FlowControl::None;
    for kv in query.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
        match k {
            "baud" => baud = v.parse().map_err(|_| "Baud không hợp lệ")?,
            "data" => bits = match v { "5" => serialport::DataBits::Five, "6" => serialport::DataBits::Six, "7" => serialport::DataBits::Seven, _ => serialport::DataBits::Eight },
            "parity" => builder_parity = match v { "e" => serialport::Parity::Even, "o" => serialport::Parity::Odd, _ => serialport::Parity::None },
            "stop" => stop = if v == "2" { serialport::StopBits::Two } else { serialport::StopBits::One },
            "flow" => flow = match v { "hw" => serialport::FlowControl::Hardware, "sw" => serialport::FlowControl::Software, _ => serialport::FlowControl::None },
            _ => {}
        }
    }
    let port = serialport::new(name, baud)
        .data_bits(bits)
        .parity(builder_parity)
        .stop_bits(stop)
        .flow_control(flow)
        .timeout(Duration::from_millis(100))
        .open()
        .map_err(|e| format!("Không mở được {name}: {e}"))?;
    let mut reader = port.try_clone().map_err(err)?;
    let mut writer = port;
    let (tx, mut rx) = unbounded_channel::<TermCmd>();
    state.terms.lock().unwrap().insert(id.clone(), tx);
    let _ = on_data.send(InvokeResponseBody::Raw(format!("\x1b[36mĐã mở {name} ({baud} baud)\x1b[0m\r\n").into_bytes()));
    let stop_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_r = stop_flag.clone();
    let app_r = app.clone();
    let id_r = id.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while !stop_r.load(std::sync::atomic::Ordering::Relaxed) {
            match reader.read(&mut buf) {
                Ok(0) => {}
                Ok(n) => {
                    log_output(&app_r, &id_r, &buf[..n]);
                    if on_data.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(_) => {
                    let _ = on_data.send(InvokeResponseBody::Raw(b"\r\n\x1b[31m[C\xe1\xbb\x95ng serial b\xe1\xbb\x8b ng\xe1\xba\xaft]\x1b[0m\r\n".to_vec()));
                    break;
                }
            }
        }
        stop_r.store(true, std::sync::atomic::Ordering::Relaxed);
        finish(&app_r, &id_r, false);
    });
    std::thread::spawn(move || {
        while let Some(cmd) = rx.blocking_recv() {
            match cmd {
                TermCmd::Data(d) => {
                    let _ = writer.write_all(&d).and_then(|_| writer.flush());
                }
                TermCmd::Resize { .. } => {}
                TermCmd::Close => break,
            }
            if stop_flag.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
        }
        stop_flag.store(true, std::sync::atomic::Ordering::Relaxed);
    });
    Ok(())
}

/// COM ports of this PC, with a description when Windows has one.
#[tauri::command]
pub fn serial_ports() -> Vec<(String, String)> {
    serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| {
            let desc = match p.port_type {
                serialport::SerialPortType::UsbPort(u) => u.product.unwrap_or_else(|| "USB".into()),
                serialport::SerialPortType::BluetoothPort => "Bluetooth".into(),
                serialport::SerialPortType::PciPort => "PCI".into(),
                serialport::SerialPortType::Unknown => String::new(),
            };
            (p.port_name, desc)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telnet_negotiation() {
        let mut t = Telnet::default();
        let (d, r) = t.feed(&[b'h', IAC, DO, TTYPE, IAC, WILL, ECHO, b'i', IAC, IAC, IAC, DO, 99], 80, 24);
        assert_eq!(d, vec![b'h', b'i', IAC]);
        assert_eq!(r, vec![IAC, WILL, TTYPE, IAC, DO, ECHO, IAC, WONT, 99]);
        // TTYPE SEND split across reads
        let (_, r1) = t.feed(&[IAC, SB, TTYPE], 80, 24);
        let (_, r2) = t.feed(&[1, IAC, SE], 80, 24);
        assert!(r1.is_empty());
        assert_eq!(&r2[..4], &[IAC, SB, TTYPE, 0]);
        let (_, r3) = t.feed(&[IAC, DO, NAWS], 80, 24);
        assert_eq!(r3, vec![IAC, WILL, NAWS, IAC, SB, NAWS, 0, 80, 0, 24, IAC, SE]);
        assert_eq!(naws(255, 24), vec![IAC, SB, NAWS, 0, 255, 255, 0, 24, IAC, SE]);
        assert_eq!(escape_input(b"ls\r"), b"ls\r\0");
        assert_eq!(escape_input(&[1, IAC]), vec![1, IAC, IAC]);
    }
}
