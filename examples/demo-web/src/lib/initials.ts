/** First letters of the first and the last word, for the avatar: "Ada King Lovelace" gives "AL". */
export function initials(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const chosen = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return chosen.map((word) => word?.charAt(0).toUpperCase() ?? '').join('');
}
