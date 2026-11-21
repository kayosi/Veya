/** Public URLs (relative to the API) for media that is always served through authorised routes. */
export const avatarUrl = (username: string, key: string | null): string | null =>
  key ? `/v1/users/${username}/avatar?v=${key.split("/").pop()?.slice(0, 8)}` : null;
