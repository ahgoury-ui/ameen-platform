/** Whether an error gives this reason. */
export const reasonIs = (reason: string) => (error: unknown): boolean => (error as { details?: { reason?: string } }).details?.reason === reason;
