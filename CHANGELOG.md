# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Releases are tagged sequentially for reproducible sibling-checkout builds rather than promising external SemVer compatibility across versions.

## [Unreleased]

### Added

- Added the `appkit-ts/web-admin` subpath export for Cloudflare Workers (`nodejs_compat`) and Node.js 26+ services (`admin_users`, `admin_sessions`, `auth_attempt_counters`, `api_keys` schema, Workers-safe `scrypt` password hashing, RFC 6238 TOTP with atomic replay protection, host-only cookie + strict `Origin` + optional `ADMIN_API_TOKEN` request auth, versioned AES-256-GCM encryption, and 32-byte CSPRNG client API keys).

### Removed

- Removed zero-consumer exports (`sweepTempFiles`, `TempSweepResult`, `TempSweepFailure`, `isOsTrashOrSnapshotDir`, `normalizeThemePreference`, `APP_DARK_COLORS`).

## [1.0.0] - 2026-12-14

### Added

- First public release.

[1.0.0]: https://github.com/nao7sep/appkit-ts/releases/tag/v1.0.0
