/** Read JSON with the caller's expected shape across Workers and Bun declarations. */
export async function readResponseJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
