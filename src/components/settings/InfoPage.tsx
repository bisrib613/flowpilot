export default function InfoPage() {
  const steps = [
    [
      "Add an account",
      "Choose a platform, add a profile, and sign in directly inside that service session.",
    ],
    [
      "Keep sessions isolated",
      "Each profile keeps its own local WebView2 storage, cookies, and optional linked Google session.",
    ],
    [
      "Run Motion Control",
      "Pair a character image with a motion reference video to segment, render, and reassemble synchronized clips.",
    ],
    [
      "Run Bulk Video",
      "Load a project JSON and output folder to generate character assets, compose inline mentions, and export merged or separate scenes.",
    ],
  ]

  return (
    <>
      <div className="info-steps">
        {steps.map((step, i) => (
          <section className="settings-card info-step" key={step[0]}>
            <div className="step-number">{String(i + 1).padStart(2, "0")}</div>
            <div>
              <h2>{step[0]}</h2>
              <p>{step[1]}</p>
            </div>
          </section>
        ))}
      </div>
      <section className="settings-card">
        <h2>Privacy & local data</h2>
        <div className="privacy-row">
          <div>
            <h3>Local-first account storage</h3>
            <p>
              Account lists, bookmarks, prompts, and browser profiles stay on your device. Flowpilot never uploads your Google account metadata externally.
            </p>
          </div>
        </div>
        <div className="privacy-row">
          <div>
            <h3>Windows Credential Manager</h3>
            <p>
              Optional passwords for Flow auto re-login and optional Behind the Name API keys are stored in Windows Credential Manager, separate from profile files.
            </p>
          </div>
        </div>
      </section>
    </>
  )
}
