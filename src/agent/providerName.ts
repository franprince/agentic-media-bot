/**
 * True when the chat provider is Google: AI_PROVIDER is unset/empty or "google".
 * Kept in a leaf module (no SDK imports) so transcription, voice and
 * verify-config can use it without loading provider.ts; re-exported there.
 */
export function isGoogleProvider(): boolean {
	const provider = process.env.AI_PROVIDER;
	return !provider || provider === "google";
}
