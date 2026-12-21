import { SESSION_COOKIE } from "@ts-ha/shared";

export { SESSION_COOKIE };

/** Map a pino level name to its numeric value (defaults to info = 30). */
export function levelNameToNumber(level: string): number {
  switch (level.toLowerCase()) {
    case "trace":
      return 10;
    case "debug":
      return 20;
    case "info":
      return 30;
    case "warn":
      return 40;
    case "error":
      return 50;
    case "fatal":
      return 60;
    default:
      return 30;
  }
}
