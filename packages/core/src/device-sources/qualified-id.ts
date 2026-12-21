/** Qualified device ids join source and device identifiers with `:`, splitting only on the first delimiter; a device id may contain it. */

/** Delimiter joining a source identifier and a device identifier. */
export const QUALIFIED_ID_DELIMITER = ":";

/** Join source and device identifiers into a qualified id. @throws Error if `source` contains the delimiter. */
export function formatQualifiedId(source: string, deviceId: string): string {
  if (source.includes(QUALIFIED_ID_DELIMITER)) {
    throw new Error(
      `Device source identifier "${source}" must not contain "${QUALIFIED_ID_DELIMITER}"`,
    );
  }
  return `${source}${QUALIFIED_ID_DELIMITER}${deviceId}`;
}

/** The result of parsing a qualified identifier into its source and device parts. */
export interface ParsedQualifiedId {
  source: string;
  deviceId: string;
}

/** Parse a qualified id, splitting on the first delimiter only. @throws Error if the identifier carries no delimiter. */
export function parseQualifiedId(qualifiedId: string): ParsedQualifiedId {
  const index = qualifiedId.indexOf(QUALIFIED_ID_DELIMITER);
  if (index === -1) {
    throw new Error(
      `Qualified identifier "${qualifiedId}" is missing a "${QUALIFIED_ID_DELIMITER}" delimiter`,
    );
  }
  return {
    source: qualifiedId.slice(0, index),
    deviceId: qualifiedId.slice(index + 1),
  };
}
