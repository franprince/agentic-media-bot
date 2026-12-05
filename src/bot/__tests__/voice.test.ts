import { afterEach, describe, expect, test } from "bun:test";
import { TranscriptionUnavailableError } from "../../services/transcription";
import { voiceFailureReply } from "../voice";

const ES =
	"🎙️ La transcripción de voz no está disponible ahora. Escribime el mensaje, por favor.";
const EN =
	"🎙️ Voice transcription is offline right now. Please type your message instead.";

const originalProvider = process.env.AI_PROVIDER;

afterEach(() => {
	if (originalProvider === undefined) delete process.env.AI_PROVIDER;
	else process.env.AI_PROVIDER = originalProvider;
});

describe("voiceFailureReply", () => {
	test("offline reply in Spanish for an es-AR user", () => {
		const error = new TranscriptionUnavailableError(
			"fetch failed",
			"http://127.0.0.1:8178/…",
		);
		expect(voiceFailureReply(error, "es-AR")).toBe(ES);
	});

	test("offline reply in English for en and for a missing language code", () => {
		const error = new TranscriptionUnavailableError(
			"fetch failed",
			"http://127.0.0.1:8178/…",
		);
		expect(voiceFailureReply(error, "en")).toBe(EN);
		expect(voiceFailureReply(error, undefined)).toBe(EN);
	});

	test("generic failure keeps the message", () => {
		expect(voiceFailureReply(new Error("boom"), "es")).toBe(
			"❌ Transcription failed: boom",
		);
	});

	test("Gemini key hint appears when AI_PROVIDER is unset", () => {
		delete process.env.AI_PROVIDER;
		expect(voiceFailureReply(new Error("API key not valid"), "en")).toContain(
			"GOOGLE_GENERATIVE_AI_API_KEY",
		);
	});

	test("Gemini key hint only for the Google provider", () => {
		process.env.AI_PROVIDER = "google";
		expect(voiceFailureReply(new Error("API key not valid"), "en")).toContain(
			"GOOGLE_GENERATIVE_AI_API_KEY",
		);
		process.env.AI_PROVIDER = "anthropic";
		expect(
			voiceFailureReply(new Error("API key not valid"), "en"),
		).not.toContain("GOOGLE_GENERATIVE_AI_API_KEY");
	});
});
