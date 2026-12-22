import { useRef, useState, type KeyboardEvent } from "react";
import { AccountButton, useSession } from "./Account.tsx";
import { Ask } from "./Ask.tsx";
import { Chat } from "./Chat.tsx";
import { describe, Live, Scoreboard, tone } from "./Live.tsx";
import { Predict } from "./Predict.tsx";
import { Scorecard } from "./Scorecard.tsx";
import { useLiveMatch, type Status } from "./useLiveMatch.ts";

const MATCH = "demo";
const STATUS_TEXT: Record<Status, string> = {
  loading: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  error: "Offline",
};
const TABS = ["Live", "Scorecard", "Predict", "Chat", "Ask"] as const;
type Tab = (typeof TABS)[number];

/** The tab named in the address ("…#Chat"), so a reload or a shared link opens the same tab. */
const tabInAddress = () => TABS.find((name) => `#${name}` === location.hash) ?? "Live";

export function App() {
  const { balls, chat, leaderboard, refreshLeaderboard, summary, status, retry } = useLiveMatch(MATCH);
  const account = useSession();
  const [tab, setTab] = useState<Tab>(tabInAddress);
  const latest = balls[0];
  // For screen readers: the newest wicket, four or six. Only ones that happen after the page opened are news.
  const openedAt = useRef(0);
  if (latest && openedAt.current === 0) openedAt.current = latest.seq;
  const bigMoment = balls.find((b) => tone(b) !== "plain" && b.seq > openedAt.current);

  function open(name: Tab) {
    setTab(name);
    history.replaceState(null, "", `#${name}`);
  }

  /** Arrow keys move between tabs, the way keyboard and screen-reader users expect. */
  function onTabKey(event: KeyboardEvent) {
    const at = TABS.indexOf(tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const name = TABS[(to + TABS.length) % TABS.length];
    open(name);
    document.getElementById(`tab-${name}`)?.focus();
  }

  return (
    <>
      <a className="skip" href="#panel">Skip to the match</a>
      <header>
        <h1>Krikbuzz Live</h1>
        <span className={`status ${status}`} role="status">{STATUS_TEXT[status]}</span>
        <AccountButton {...account} />
      </header>
      <main>
        {status === "error" && (
          <section className="banner" role="alert">
            <p>We can't reach the match. Check your connection. We keep trying. The last scorecard is saved in the Scorecard tab.</p>
            <button onClick={retry}>Try again now</button>
          </section>
        )}
        {status === "reconnecting" && latest && <p className="banner" role="status">Connection lost. Reconnecting… you will not miss a ball.</p>}
        {!latest && status !== "error" && <p className="notice">Loading the match…</p>}
        {latest && <Scoreboard balls={balls} />}
        {/* Screen readers hear only wickets, fours and sixes, not every single ball. */}
        {/* The over is part of the text, so a second "FOUR!" is a new sentence and is read out too. */}
        <p className="sr-only" aria-live="polite">{bigMoment && `${describe(bigMoment)} Over ${bigMoment.over - 1}.${bigMoment.ball}.`}</p>

        <div className="tabs" role="tablist" aria-label="Sections" onKeyDown={onTabKey}>
          {TABS.map((name) => (
            <button key={name} id={`tab-${name}`} role="tab" aria-selected={tab === name} aria-controls="panel"
              tabIndex={tab === name ? 0 : -1} onClick={() => open(name)}>
              {name}
            </button>
          ))}
        </div>
        <section id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={-1}>
          {tab === "Scorecard" && <Scorecard matchId={MATCH} lastSeq={latest?.seq ?? 0} />}
          {tab === "Chat" && <Chat matchId={MATCH} messages={chat} account={account} />}
          {tab === "Ask" && <Ask matchId={MATCH} account={account} />}
          {tab === "Live" && latest && <Live balls={balls} summary={summary} />}
          {tab === "Predict" && latest && <Predict matchId={MATCH} latest={latest} leaderboard={leaderboard} refreshLeaderboard={refreshLeaderboard} account={account} />}
          {(tab === "Live" || tab === "Predict") && !latest && <p className="notice">Waiting for the first ball…</p>}
        </section>
      </main>
    </>
  );
}
