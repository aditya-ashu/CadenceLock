# CadenceLock

**Your typing rhythm, used as a key.**

CadenceLock is a browser-based demonstration of **keystroke-dynamics
authentication**. It records the timing between consecutive keystrokes,
builds a reference typing profile from repeated enrollment attempts, and
compares later attempts against that profile.

> **Disclaimer:** This is an educational demonstration, not
> production-grade authentication. Keystroke rhythm is a weak biometric
> signal, and this project should not be used to protect real accounts,
> sensitive information, or systems.

## Features

-   **Three-attempt enrollment:** Record three clean passphrase entries
    to build a reference profile.
-   **Keystroke timing:** Capture timestamps for printable keystrokes
    using the browser's `performance.now()` API.
-   **Edit and paste handling:** Reject attempts that involve edits,
    paste/drop actions, or long pauses.
-   **Rhythm verification:** Compare each interval in a new attempt with
    the corresponding reference interval.
-   **Adjustable tolerance:** Change the similarity threshold from
    strict to lenient.
-   **Live analysis:** View a compact rhythm overview and comparison
    statistics.
-   **Interval chart and data table:** Inspect reference intervals,
    captured intervals, differences, and match values.
-   **Verification history:** Review the five most recent scored
    verification attempts in the current page session.
-   **Two visual themes:** Switch between dark and light themes.
-   **Responsive layout:** Use the interface on desktop and smaller
    screens.

## Built with

CadenceLock uses only native browser technologies:

-   HTML5
-   CSS3
-   Vanilla JavaScript

There are **no frontend frameworks, third-party JavaScript libraries,
CSS frameworks, package dependencies, build tools, or external CDNs**.

## Project structure

``` text
CadenceLock/
├── index.html
├── style.css
├── script.js
└── README.md
```

## Run locally

No installation or build step is required.

1.  Download or clone this repository.
2.  Open the project folder.
3.  Open `index.html` in a modern browser.

Alternatively, use a local development server such as the VS Code Live
Server extension.

## How it works

### 1. Enrollment

The user types the displayed passphrase three times. For each attempt,
the application records the time of each printable keystroke and
calculates the intervals between consecutive keystrokes.

After three valid attempts, it builds a reference profile. For every
interval position, the profile stores:

-   The mean interval across the three enrollment attempts.
-   The sample standard deviation, used as an estimate of the user's
    variation at that position.

### 2. Verification

A verification attempt is compared with the reference profile, interval
by interval.

For interval position `i`:

``` text
differenceᵢ = |typedᵢ - referenceᵢ|

scaleᵢ = max(referenceᵢ, 80 ms) + spreadᵢ

matchᵢ = 1 - min(1, differenceᵢ / scaleᵢ)
```

The overall similarity is the average interval match, expressed as a
percentage:

``` text
similarity = average(matchᵢ) × 100
```

The attempt is granted or denied by comparing the displayed similarity
with the required threshold.

### 3. Tolerance

The tolerance control changes the required similarity threshold. It does
**not** change the measured similarity.

-   At the strict end, the required similarity is 85%.
-   At the lenient end, the required similarity is 55%.
-   The default middle setting requires 70%.

These values are demonstration parameters, not security standards or
validated biometric thresholds.

### 4. Invalid attempts

An attempt is not scored if it contains an edit, uses paste/drop, has an
incorrect passphrase, or contains a pause longer than four seconds
between consecutive keystrokes.

Invalid attempts must be restarted. They are not added to the
verification history.

## Privacy and data handling

CadenceLock runs entirely in the browser. It does not send typing data
to a server or external API.

The enrollment profile, current attempt, and verification history are
held in page memory and are cleared when the page is reset or reloaded.
The selected theme is stored in `sessionStorage` for the current browser
tab session.

The passphrase is fixed in the client-side JavaScript and is visible to
anyone inspecting the source code. **It is not a secret and must not be
treated as one.**

## Limitations

-   Keystroke dynamics can vary with fatigue, keyboard hardware, typing
    conditions, and other factors.
-   Three enrollment attempts provide only a small sample of a person's
    typing behaviour.
-   The similarity calculation is a simplified demonstration and has not
    been validated as a reliable identity-verification method.
-   The passphrase is visible in the page and source code.
-   There is no backend, account system, encrypted credential storage,
    or production security layer.

For these reasons, CadenceLock is intended for learning and
demonstration only.

## Project purpose

CadenceLock was created as a hands-on project to explore frontend
development with native HTML, CSS, and JavaScript, along with the basic
ideas behind keystroke-dynamics comparison.

------------------------------------------------------------------------

**CadenceLock · SCRIPT WARS 2026**
