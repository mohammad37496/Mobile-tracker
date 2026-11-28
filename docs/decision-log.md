# Architecture decision log

## ADR-0001: Keep destination integration undecided

- **Status:** Accepted
- **Decision:** Do not configure a production host, API base URL, identity provider, database, storage provider, or deployment target until the owner supplies the existing site's constraints.
- **Reason:** Guessing these values risks coupling the new product to the wrong system or modifying an unrelated production site.
- **Consequence:** The current OpenAPI document has no `servers` entry; backend persistence and identity are ports, not vendor-specific implementations.

## ADR-0002: Native Android companion, not a repackaged reference APK

- **Status:** Proposed
- **Decision:** Build a clean Android application from independently authored source. Kotlin is the proposed implementation language; UI toolkit and minimum supported API remain open until the supported-device matrix is agreed.
- **Reason:** Repackaging or copying opaque code would inherit unknown behavior and licensing/security risks.

## ADR-0003: Explicit opt-in capability modules

- **Status:** Accepted
- **Decision:** Each data category is independently disabled by default, with a user-visible consent record, OS permission check, status and stop action.
- **Reason:** A device registration grant is not blanket permission to collect all device data.

## ADR-0004: API-first, adapter-neutral contract

- **Status:** Accepted
- **Decision:** Version the API contract and logical model before binding to a framework or database.
- **Reason:** This enables integration into an existing site or a separate service without changing the Android client contract.

## ADR-0005: Provisional Android build baseline

- **Status:** Proposed; validate on the intended device matrix before release
- **Decision:** Start with Kotlin native Android Views, compileSdk/targetSdk 37 and minSdk 26. Use AGP 9.5.0 built-in Kotlin support and Gradle 9.9.2 as the initial build pairing.
- **Reason:** The local environment has Android SDK platforms 36/37, Build Tools 34/36 and the matching Gradle/plugin artifacts cached. A modern baseline avoids promising compatibility with obsolete Android releases before the owner confirms device requirements.
- **Consequence:** The package ID `dev.devicecontrol.companion` and minSdk 26 are provisional and must be reviewed before distribution.
