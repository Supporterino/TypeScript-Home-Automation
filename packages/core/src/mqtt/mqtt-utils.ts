/** Check if an MQTT topic pattern contains wildcards (+ or #). */
export function hasWildcard(pattern: string): boolean {
  return pattern.includes("+") || pattern.includes("#");
}

/** Pre-split a wildcard pattern at subscribe time for reuse in `topicMatchesParts`. */
export function splitPattern(pattern: string): string[] {
  return pattern.split("/");
}

/** Match a topic against a pre-split wildcard pattern without re-splitting it. */
export function topicMatchesParts(patternParts: string[], topic: string): boolean {
  const topicParts = topic.split("/");

  for (let i = 0; i < patternParts.length; i++) {
    if (patternParts[i] === "#") {
      return true;
    }
    if (patternParts[i] === "+") {
      if (i >= topicParts.length) return false;
      continue;
    }
    if (patternParts[i] !== topicParts[i]) {
      return false;
    }
  }

  return patternParts.length === topicParts.length;
}

/**
 * Match an MQTT topic pattern: `+` matches exactly one level, `#` zero or more remaining
 * levels and must be last. Splits the pattern and delegates to `topicMatchesParts`.
 */
export function topicMatches(pattern: string, topic: string): boolean {
  return topicMatchesParts(pattern.split("/"), topic);
}
