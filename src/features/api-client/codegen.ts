import type { Prepared } from "./apiClient";

/** Turns a prepared request (variables resolved) into code for other tools and languages. */
export type CodeLang = "curl" | "curl-win" | "fetch" | "axios" | "python" | "powershell" | "csharp" | "go";

export const CODE_LANGS: { id: CodeLang; label: string }[] = [
  { id: "curl", label: "cURL (bash)" },
  { id: "curl-win", label: "cURL (cmd.exe)" },
  { id: "fetch", label: "JavaScript fetch" },
  { id: "axios", label: "Node.js axios" },
  { id: "python", label: "Python requests" },
  { id: "powershell", label: "PowerShell" },
  { id: "csharp", label: "C# HttpClient" },
  { id: "go", label: "Go net/http" },
];

const js = (s: string) => JSON.stringify(s);
const py = (s: string) => JSON.stringify(s);
const sh = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
const cmd = (s: string) => '"' + s.replace(/"/g, '\\"').replace(/%/g, "%%") + '"';
const ps = (s: string) => "'" + s.replace(/'/g, "''") + "'";
const cs = (s: string) => '@"' + s.replace(/"/g, '""') + '"';
const go = (s: string) => (s.includes("`") ? JSON.stringify(s) : "`" + s + "`");

const textBody = (p: Prepared) => (p.body.kind === "text" ? p.body.text : p.body.kind === "form" ? new URLSearchParams(p.body.fields).toString() : "");
const contentType = (p: Prepared) => p.headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
const isJson = (p: Prepared) => /json/i.test(contentType(p));
/** multipart: the Content-Type header carries a boundary chosen by the client, so it is left out. */
const headersFor = (p: Prepared) => (p.body.kind === "multipart" ? p.headers.filter(([k]) => k.toLowerCase() !== "content-type") : p.headers);

function curl(p: Prepared, q: (s: string) => string, cont: string): string {
  const parts = ["curl" + (p.method === "GET" ? "" : " -X " + p.method) + " " + q(p.url)];
  headersFor(p).forEach(([k, v]) => parts.push("-H " + q(`${k}: ${v}`)));
  if (p.body.kind === "text" && p.body.text) parts.push("--data-raw " + q(p.body.text));
  if (p.body.kind === "form") p.body.fields.forEach(([k, v]) => parts.push("--data-urlencode " + q(`${k}=${v}`)));
  if (p.body.kind === "multipart") p.body.fields.forEach((f) => parts.push("-F " + q(`${f.name}=${f.isFile ? "@" + f.value : f.value}`)));
  return parts.join(cont);
}

function fetchCode(p: Prepared): string {
  const lines: string[] = [];
  const opts: string[] = [`  method: ${js(p.method)},`];
  const hs = headersFor(p);
  if (hs.length) opts.push("  headers: {\n" + hs.map(([k, v]) => `    ${js(k)}: ${js(v)},`).join("\n") + "\n  },");
  if (p.body.kind === "multipart") {
    lines.push("const form = new FormData();");
    p.body.fields.forEach((f) =>
      lines.push(f.isFile ? `form.append(${js(f.name)}, fileInput.files[0]); // ${f.value}` : `form.append(${js(f.name)}, ${js(f.value)});`),
    );
    opts.push("  body: form,");
  } else if (p.body.kind === "form") opts.push(`  body: new URLSearchParams(${JSON.stringify(Object.fromEntries(p.body.fields))}),`);
  else if (p.body.kind === "text" && p.body.text) opts.push(`  body: ${isJson(p) ? "JSON.stringify(" + safeJson(p.body.text, 2) + ")" : js(p.body.text)},`);
  lines.push(`const res = await fetch(${js(p.url)}, {\n${opts.join("\n")}\n});`);
  lines.push("console.log(res.status, await res.text());");
  return lines.join("\n");
}

/** Pretty JSON when the body parses, else the text as a string literal. */
function safeJson(text: string, indent: number): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2).replace(/\n/g, "\n" + " ".repeat(indent));
  } catch {
    return js(text);
  }
}

function axios(p: Prepared): string {
  const lines = ['const axios = require("axios");'];
  const cfg: string[] = [`  method: ${js(p.method.toLowerCase())},`, `  url: ${js(p.url)},`];
  const hs = headersFor(p);
  if (p.body.kind === "multipart") {
    lines.push('const FormData = require("form-data");', 'const fs = require("fs");', "const form = new FormData();");
    p.body.fields.forEach((f) => lines.push(`form.append(${js(f.name)}, ${f.isFile ? `fs.createReadStream(${js(f.value)})` : js(f.value)});`));
    cfg.push("  headers: { ...form.getHeaders()" + hs.map(([k, v]) => `, ${js(k)}: ${js(v)}`).join("") + " },", "  data: form,");
  } else {
    if (hs.length) cfg.push("  headers: {\n" + hs.map(([k, v]) => `    ${js(k)}: ${js(v)},`).join("\n") + "\n  },");
    if (p.body.kind === "form") cfg.push(`  data: new URLSearchParams(${JSON.stringify(Object.fromEntries(p.body.fields))}).toString(),`);
    else if (p.body.kind === "text" && p.body.text) cfg.push(`  data: ${isJson(p) ? safeJson(p.body.text, 2) : js(p.body.text)},`);
  }
  lines.push(`const res = await axios({\n${cfg.join("\n")}\n});`, "console.log(res.status, res.data);");
  return lines.join("\n");
}

function python(p: Prepared): string {
  const lines = ["import requests", ""];
  const args = [py(p.method), py(p.url)];
  const hs = headersFor(p);
  if (hs.length) {
    lines.push("headers = {\n" + hs.map(([k, v]) => `    ${py(k)}: ${py(v)},`).join("\n") + "\n}");
    args.push("headers=headers");
  }
  if (p.body.kind === "form") {
    lines.push("data = {\n" + p.body.fields.map(([k, v]) => `    ${py(k)}: ${py(v)},`).join("\n") + "\n}");
    args.push("data=data");
  } else if (p.body.kind === "multipart") {
    const files = p.body.fields.filter((f) => f.isFile);
    const data = p.body.fields.filter((f) => !f.isFile);
    if (data.length) {
      lines.push("data = {\n" + data.map((f) => `    ${py(f.name)}: ${py(f.value)},`).join("\n") + "\n}");
      args.push("data=data");
    }
    if (files.length) {
      lines.push("files = {\n" + files.map((f) => `    ${py(f.name)}: open(${py(f.value)}, "rb"),`).join("\n") + "\n}");
      args.push("files=files");
    }
  } else if (p.body.kind === "text" && p.body.text) {
    lines.push("payload = " + py(p.body.text));
    args.push("data=payload.encode()");
  }
  lines.push("", `res = requests.request(${args.join(", ")})`, "print(res.status_code, res.text)");
  return lines.join("\n");
}

function powershell(p: Prepared): string {
  const lines: string[] = [];
  const hs = headersFor(p).filter(([k]) => k.toLowerCase() !== "content-type");
  const args = [`-Method ${p.method}`, `-Uri ${ps(p.url)}`];
  if (hs.length) {
    lines.push("$headers = @{\n" + hs.map(([k, v]) => `    ${ps(k)} = ${ps(v)}`).join("\n") + "\n}");
    args.push("-Headers $headers");
  }
  const ct = contentType(p);
  if (p.body.kind === "multipart") {
    lines.push("$form = @{\n" + p.body.fields.map((f) => `    ${ps(f.name)} = ${f.isFile ? `Get-Item ${ps(f.value)}` : ps(f.value)}`).join("\n") + "\n}");
    args.push("-Form $form");
  } else if (p.body.kind === "form") {
    lines.push("$body = @{\n" + p.body.fields.map(([k, v]) => `    ${ps(k)} = ${ps(v)}`).join("\n") + "\n}");
    args.push("-Body $body");
  } else if (p.body.kind === "text" && p.body.text) {
    lines.push("$body = @'\n" + p.body.text + "\n'@");
    args.push("-Body $body");
  }
  if (ct && p.body.kind !== "multipart") args.push(`-ContentType ${ps(ct)}`);
  lines.push(`$res = Invoke-WebRequest ${args.join(" `\n    ")}`, "$res.StatusCode; $res.Content");
  return lines.join("\n");
}

function csharp(p: Prepared): string {
  const lines = ["using var client = new HttpClient();", `var request = new HttpRequestMessage(new HttpMethod(${js(p.method)}), ${js(p.url)});`];
  const ct = contentType(p);
  headersFor(p)
    .filter(([k]) => k.toLowerCase() !== "content-type")
    .forEach(([k, v]) => lines.push(`request.Headers.TryAddWithoutValidation(${js(k)}, ${js(v)});`));
  if (p.body.kind === "text" && p.body.text)
    lines.push(`request.Content = new StringContent(${cs(p.body.text)}, System.Text.Encoding.UTF8, ${js(ct.split(";")[0] || "text/plain")});`);
  if (p.body.kind === "form")
    lines.push(
      "request.Content = new FormUrlEncodedContent(new Dictionary<string, string> {\n" +
        p.body.fields.map(([k, v]) => `    [${js(k)}] = ${js(v)},`).join("\n") +
        "\n});",
    );
  if (p.body.kind === "multipart") {
    lines.push("var form = new MultipartFormDataContent();");
    p.body.fields.forEach((f) =>
      lines.push(
        f.isFile
          ? `form.Add(new StreamContent(File.OpenRead(${cs(f.value)})), ${js(f.name)}, Path.GetFileName(${cs(f.value)}));`
          : `form.Add(new StringContent(${js(f.value)}), ${js(f.name)});`,
      ),
    );
    lines.push("request.Content = form;");
  }
  lines.push("var res = await client.SendAsync(request);", "Console.WriteLine($\"{(int)res.StatusCode} {await res.Content.ReadAsStringAsync()}\");");
  return lines.join("\n");
}

function goCode(p: Prepared): string {
  const imports = ['"fmt"', '"io"', '"net/http"'];
  const lines: string[] = [];
  let body = "nil";
  if (p.body.kind === "text" || p.body.kind === "form") {
    const t = textBody(p);
    if (t) {
      imports.push('"strings"');
      body = `strings.NewReader(${go(t)})`;
    }
  }
  if (p.body.kind === "multipart") lines.push("\t// multipart: xem mime/multipart (multipart.NewWriter)");
  lines.push(`\treq, err := http.NewRequest(${js(p.method)}, ${js(p.url)}, ${body})`, "\tif err != nil {\n\t\tpanic(err)\n\t}");
  p.headers.forEach(([k, v]) => lines.push(`\treq.Header.Set(${js(k)}, ${js(v)})`));
  lines.push(
    "\tres, err := http.DefaultClient.Do(req)",
    "\tif err != nil {\n\t\tpanic(err)\n\t}",
    "\tdefer res.Body.Close()",
    "\tdata, _ := io.ReadAll(res.Body)",
    "\tfmt.Println(res.StatusCode, string(data))",
  );
  return `package main\n\nimport (\n${imports.map((i) => "\t" + i).join("\n")}\n)\n\nfunc main() {\n${lines.join("\n")}\n}`;
}

export function generateCode(p: Prepared, lang: CodeLang): string {
  switch (lang) {
    case "curl":
      return curl(p, sh, " \\\n  ");
    case "curl-win":
      return curl(p, cmd, " ^\n  ");
    case "fetch":
      return fetchCode(p);
    case "axios":
      return axios(p);
    case "python":
      return python(p);
    case "powershell":
      return powershell(p);
    case "csharp":
      return csharp(p);
    case "go":
      return goCode(p);
  }
}
