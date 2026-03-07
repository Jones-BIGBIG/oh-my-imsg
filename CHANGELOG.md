# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2025-02-23

## [1.0.1] - 2026-03-07

### Fixed
- Fixed JSON parsing bug: removed erroneous JSONC comment stripping that broke URLs containing `//` (e.g., `https://api...`)
- Fixed config reload on `i-start` to properly load LLM settings
- Added LLM config parameters to `i-config` tool (`llmBaseURL`, `llmApiKey`, `llmModel`)



### Added
- Initial release of oh-my-imsg for OpenCode
- Shell command execution with `$` prefix (e.g., `$ ls -la`, `$ pwd`)
- Natural language chat via external LLM API
- Message polling and monitoring
- Sender authorization whitelist
- LLM API support with user configuration
- Support for multiple API formats:
  - OpenAI compatible APIs (default)
  - Anthropic Claude native API (`/v1/messages`)
  - Google Gemini native API (`:generateContent`)
  - Auto-detection of API type from baseURL
- Retry mechanism for API calls (3 retries with exponential backoff)
- Error handling for common HTTP errors (429, 401, 402, 404, 5xx)
- 30-second timeout for API requests
- Debug mode with file logging
- CLI tool for testing (`bun run cli`)

### Security
- Dangerous command detection and blocking
- Sender whitelist authorization
- Only exports `default` and type definitions (prevents OpenCode crash)

### Documentation
- Bilingual README (Chinese and English)
- Configuration examples
- Non-compatible API solutions documentation
- Troubleshooting guide

### Technical Details
- Built with TypeScript and Bun
- Uses Bun's native shell for command execution
- Polls iMessage database at configurable intervals
- Supports both phone numbers and email addresses as senders

## [0.1.0] - 2025-02-22

### Added
- Initial project setup
- Basic plugin structure
- iMessage database reading capability
- Core message handling logic

---

## Version History Summary

| Version | Date | Highlights |
|---------|------|------------|
| 1.0.0 | 2025-02-23 | First stable release with multi-API support |
| 0.1.0 | 2025-02-22 | Initial prototype |
