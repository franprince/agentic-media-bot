import { isGoogleProvider } from "../agent/providerName";
import { TranscriptionUnavailableError } from "../services/transcription";

const OFFLINE_ES =
	"🎙️ La transcripción de voz no está disponible ahora. Escribime el mensaje, por favor.";
const OFFLINE_EN =
	"🎙️ Voice transcription is offline right now. Please type your message instead.";

/**
 * Builds the text shown to the user when a voice note could not be transcribed.
 * @param languageCode Telegram's `ctx.from.language_code`.
 */
export function voiceFailureReply(
	error: unknown,
	languageCode?: string,
): string {
	if (error instanceof TranscriptionUnavailableError) {
		return languageCode?.toLowerCase().startsWith("es") ? OFFLINE_ES : OFFLINE_EN;
	}

	let msg = (error instanceof Error && error.message) || "Unknown error";
	const lower = msg.toLowerCase();
	if (
		isGoogleProvider() &&
		(lower.includes("api key") || lower.includes("apikey"))
	) {
		msg =
			"API key not valid. Please ensure GOOGLE_GENERATIVE_AI_API_KEY is configured with a valid Gemini API key in your .env.local file.";
	}
	return `❌ Transcription failed: ${msg}`;
}
