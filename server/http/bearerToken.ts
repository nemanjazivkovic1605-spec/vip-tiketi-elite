const MAX_BEARER_TOKEN_LENGTH = 16 * 1024;

export function readBearerToken(header: string | undefined): string | null {
  if (!header || header.length > MAX_BEARER_TOKEN_LENGTH + 16) return null;
  const match = header.match(/^Bearer\s+(\S+)$/i);
  const token = match?.[1];
  return token && token.length <= MAX_BEARER_TOKEN_LENGTH ? token : null;
}
