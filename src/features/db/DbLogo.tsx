import type { DbKind } from "./dbApi";

export type DbFlavor = DbKind | "mariadb";

/** Small mark for a database type (simple shapes in the product's colours). */
export default function DbLogo({ kind, size = 18 }: { kind: DbFlavor; size?: number }) {
  const s = { width: size, height: size, flex: "none" as const };
  switch (kind) {
    case "mysql":
      return (
        <svg viewBox="0 0 24 24" style={s}>
          <path d="M3 17c2-1 3.5-4 6-6.5 2.2-2.2 5-3.5 8.5-3 1.5.2 2.8 1 3.5 2-1.8-.4-3 0-4 .8 1.6 1.2 2.4 3 2.6 5.2-1.2-1.2-2.4-1.9-3.7-2.1-.8 2.3-2.7 4.3-5.6 5.2 1.3-1.4 2-3 2-4.6-2.6.6-5.6 2.1-9.3 3z" fill="#00758f" />
          <circle cx="17.3" cy="9.3" r="0.8" fill="#f29111" />
        </svg>
      );
    case "mariadb":
      return (
        <svg viewBox="0 0 24 24" style={s}>
          <path d="M4 18c3-1 4-5 7-8s6-4 9-4c-1 1-1.5 2.5-2 4-.8 2.6-2.4 5-5.4 6.6C10 18 7 18.4 4 18z" fill="#c0765a" />
          <path d="M6 20c2.5.3 5-.2 7-1.4" stroke="#1f305f" strokeWidth="1.4" fill="none" strokeLinecap="round" />
        </svg>
      );
    case "postgres":
      return (
        <svg viewBox="0 0 24 24" style={s}>
          <path d="M12 3c-4.4 0-7.5 2.6-7.5 6.6 0 3.2 1.2 6.4 2.6 8.6.8 1.2 1.9 1.5 2.6.6.5-.6.7-1.8.8-3 .9.3 1.9.3 3 .1 0 1.6.2 3.4 1 4.2.9.9 2.4.6 2.9-1 .4-1.3.4-3 .3-4.4 1.6-1.6 2.8-3.9 2.8-6.2C20.5 5.4 16.6 3 12 3z" fill="#336791" />
          <circle cx="9.3" cy="9" r="1" fill="#fff" />
          <path d="M14.5 8.5c1 .8 1.2 2.4.6 3.6" stroke="#fff" strokeWidth="1.2" fill="none" strokeLinecap="round" />
        </svg>
      );
    case "oracle":
      return (
        <svg viewBox="0 0 24 24" style={s}>
          <rect x="2.5" y="6.5" width="19" height="11" rx="5.5" fill="none" stroke="#c74634" strokeWidth="3" />
        </svg>
      );
    case "sqlite":
      return (
        <svg viewBox="0 0 24 24" style={s}>
          <rect x="3" y="3" width="13" height="18" rx="2.5" fill="#0f80cc" />
          <path d="M19.5 3.5c-3 2-5.5 6.5-6.5 13.5l-1 4c1.6-4 3-6.5 5-9 1.6-2 2.8-5 2.5-8.5z" fill="#7cc3f0" />
        </svg>
      );
    case "redis":
      return (
        <svg viewBox="0 0 24 24" style={s}>
          <path d="M12 4 3 8l9 4 9-4z" fill="#ff4438" />
          <path d="M3 12l9 4 9-4" stroke="#d82c20" strokeWidth="2.2" fill="none" strokeLinejoin="round" />
          <path d="M3 16l9 4 9-4" stroke="#a41e11" strokeWidth="2.2" fill="none" strokeLinejoin="round" />
        </svg>
      );
  }
}
