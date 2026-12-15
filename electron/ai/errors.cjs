// The one error type the AI connections throw (design: docs/ai.md). `code` is what the renderer
// branches on; `message` is shown as written; `details` carries what a provider said of a limit
// (model, limit, perDay, freeTier, retryAfterS, outOfCredit), as far as it said it.
//
// Codes:
//   ai_network         the provider could not be reached, or stopped answering
//   ai_provider_error  the provider refused or sent something unreadable
//   ai_rate_limited    the provider's request limit (HTTP 429)
//   ai_usage_limit     the ChatGPT plan, or NotePane's share of it, is used up
//   ai_signed_out      ChatGPT sign-in is needed (again)
//   ai_no_key          the provider needs an API key and has none
//   ai_cli_missing     the Codex CLI is not installed
//   ai_cli_signed_out  the Codex CLI is installed but not signed in
//   ai_off             AI is turned off in Settings › AI
//   ai_no_model        no model is picked
//   ai_cancelled       the request was stopped
class AiError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "AiError";
    this.code = code;
    this.details = details;
  }
}

// What crosses IPC: an Error's own fields do not survive structured cloning as a class.
function serializeAiError(error) {
  if (error instanceof AiError) {
    return { code: error.code, message: error.message, details: error.details };
  }
  return { code: "ai_provider_error", message: error?.message || String(error), details: null };
}

module.exports = { AiError, serializeAiError };
