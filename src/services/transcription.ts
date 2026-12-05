import { google } from "@ai-sdk/google";
import { generateText } from "ai";
import { isGoogleProvider } from "../agent/providerName";

/**
 * Thrown when a configured transcription endpoint (explicit or derived from
 * AI_PROVIDER) fails in any way: the request rejects, the response is not OK,
 * or an OK response carries no `text`. Callers can turn it into an "offline" reply.
 */
export class TranscriptionUnavailableError extends Error {
	readonly url: string;
	readonly status?: number;

	constructor(message: string, url: string, status?: number) {
		super(message);
		this.name = "TranscriptionUnavailableError";
		this.url = url;
		this.status = status;
	}
}

/**
 * Resolves the audio transcription URL based on environment configuration.
 *
 * Priority:
 * 1. Explicit TRANSCRIPTION_URL env var
 * 2. Derived from AI_PROVIDER (ollama → local Ollama endpoint, openai → OpenAI endpoint)
 * 3. null — no endpoint configured
 */
function resolveTranscriptionUrl(): string | null {
	if (process.env.TRANSCRIPTION_URL) {
		return process.env.TRANSCRIPTION_URL;
	}
	if (process.env.AI_PROVIDER === "ollama") {
		const base = process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434";
		return `${base}/v1/audio/transcriptions`;
	}
	if (process.env.AI_PROVIDER === "openai") {
		const base = process.env.OPENAI_BASE_URL ?? "https://api.openai.com";
		return `${base}/v1/audio/transcriptions`;
	}
	return null;
}

/**
 * Derives a safe file extension from a MIME type string.
 * Used to give the multipart file upload the correct extension so
 * Whisper-compatible servers can identify the audio codec.
 *
 * @example mimeTypeToExtension("audio/mpeg") → "mp3"
 */
function mimeTypeToExtension(mimeType: string): string {
	const mimeToExt: Record<string, string> = {
		"audio/mpeg": "mp3",
		"audio/mp3": "mp3",
		"audio/ogg": "ogg",
		"audio/webm": "webm",
		"audio/wav": "wav",
		"audio/x-wav": "wav",
		"audio/flac": "flac",
		"audio/mp4": "m4a",
		"audio/aac": "aac",
	};
	const normalized = mimeType.split(";")[0].trim().toLowerCase();
	return mimeToExt[normalized] ?? normalized.split("/")[1] ?? "ogg";
}

/**
 * Transcribe an audio file buffer using the configured provider.
 * Supports OpenAI/Whisper compatible APIs (e.g. a local whisper.cpp server)
 * as well as Gemini 1.5 Flash for the Google provider.
 *
 * Provider rules:
 * 1. A resolved URL (explicit TRANSCRIPTION_URL, or derived from AI_PROVIDER=ollama|openai)
 *    is always used and hard-fails with TranscriptionUnavailableError; nothing falls through.
 * 2. With no URL and the Google provider (AI_PROVIDER=google or unset), Gemini 1.5 Flash is used.
 * 3. With no URL for any other provider, a configuration error is thrown.
 *
 * @param audioBuffer The binary content of the audio file.
 * @param mediaType The MIME type of the audio (e.g. 'audio/ogg', 'audio/mp3').
 * @returns The raw text transcription.
 */
export async function transcribeAudio(
	audioBuffer: Buffer | ArrayBuffer,
	mediaType: string,
): Promise<string> {
	const transcriptionUrl = resolveTranscriptionUrl();

	if (transcriptionUrl) {
		const ext = mimeTypeToExtension(mediaType);
		const formData = new FormData();
		const blob = new Blob([audioBuffer], { type: mediaType });
		formData.append("file", blob, `audio.${ext}`);
		formData.append("model", process.env.TRANSCRIPTION_MODEL || "whisper-1");

		const apiKey =
			process.env.TRANSCRIPTION_API_KEY ||
			process.env.OPENAI_API_KEY ||
			(process.env.AI_PROVIDER === "ollama"
				? process.env.OLLAMA_API_KEY || "ollama"
				: "");

		const headers: Record<string, string> = {};
		if (apiKey) {
			headers["Authorization"] = `Bearer ${apiKey}`;
		}

		console.log(`📡 Sending audio to transcription API: ${transcriptionUrl}`);
		let response: Response;
		try {
			response = await fetch(transcriptionUrl, {
				method: "POST",
				headers,
				body: formData,
			});
		} catch (e: any) {
			throw new TranscriptionUnavailableError(
				e?.message ?? String(e),
				transcriptionUrl,
			);
		}

		if (!response.ok) {
			const errText = await response.text().catch(() => "");
			throw new TranscriptionUnavailableError(
				`Transcription API returned status ${response.status}: ${errText}`,
				transcriptionUrl,
				response.status,
			);
		}

		let result: any;
		try {
			result = await response.json();
		} catch (e: any) {
			throw new TranscriptionUnavailableError(
				`Transcription API returned an unreadable response: ${e?.message ?? e}`,
				transcriptionUrl,
				response.status,
			);
		}
		if (typeof result?.text !== "string") {
			throw new TranscriptionUnavailableError(
				"Transcription API returned OK but no 'text' field in response.",
				transcriptionUrl,
				response.status,
			);
		}
		return result.text.trim();
	}

	if (!isGoogleProvider()) {
		throw new Error(
			"No transcription endpoint is configured. Set TRANSCRIPTION_URL " +
				"(and optional TRANSCRIPTION_API_KEY), e.g. a local whisper.cpp server.",
		);
	}

	// Google provider (AI_PROVIDER=google or unset) with no URL: Gemini 1.5 Flash (handles native audio files)
	const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
	if (!apiKey) {
		throw new Error(
			"No valid transcription provider is configured. Please either:\n" +
				"1. Set a valid GOOGLE_GENERATIVE_AI_API_KEY to use Gemini 1.5 Flash.\n" +
				"2. Configure a Whisper-compatible endpoint by setting TRANSCRIPTION_URL (and optional TRANSCRIPTION_API_KEY).",
		);
	}

	const { text } = await generateText({
		model: google("gemini-1.5-flash"),
		messages: [
			{
				role: "user",
				content: [
					{
						type: "text",
						text: "Transcribe the audio in this file. Output ONLY the raw transcribed text. If the audio is empty or has no spoken words, output an empty string. Do not add any preamble, quotes, or notes.",
					},
					{
						type: "file",
						data: audioBuffer,
						mimeType: mediaType,
					},
				],
			},
		],
	});

	return text.trim();
}
