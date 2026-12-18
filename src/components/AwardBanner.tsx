import { useState } from 'react'
import './AwardBanner.css'

const AWARD_ALERT_KEY = 'oasis-alert:sans-2026-winner'

function isDismissed(): boolean {
  try {
    return window.localStorage.getItem(AWARD_ALERT_KEY) === 'dismissed'
  } catch {
    return false
  }
}

export default function AwardBanner() {
  const [dismissed, setDismissed] = useState(isDismissed)

  if (dismissed) return null

  function dismiss() {
    setDismissed(true)
    try {
      window.localStorage.setItem(AWARD_ALERT_KEY, 'dismissed')
    } catch { /* The banner still closes if storage is unavailable. */ }
  }

  return (
    <aside className="award-banner" aria-label="SANS Difference Makers Awards announcement">
      <div className="award-banner-inner">
        <span className="award-banner-label">Award winner</span>
        <div className="award-banner-message">
          <strong>OWASP OASIS won Innovation of the Year at the 2026 SANS Difference Makers Awards.</strong>
          <span className="award-banner-date">December 16, 2026</span>
        </div>
        <a className="award-banner-action" href="/news">
          Read the announcement
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>
        </a>
        <button className="award-banner-dismiss" type="button" onClick={dismiss} aria-label="Dismiss awards announcement">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12"/><path d="m18 6-12 12"/></svg>
        </button>
      </div>
    </aside>
  )
}
