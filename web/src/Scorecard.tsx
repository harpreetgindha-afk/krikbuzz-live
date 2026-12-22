// The full scorecard. It is fetched again after every ball while this tab is open.
// The last copy is also kept on the phone, so it can still be read with no network.
import { useEffect, useState } from "react";
import type { Scorecard as Card } from "../../server/scorecard.ts";
import { api } from "./api.ts";

const KEY = "krikbuzz-scorecard";

function savedCopy(): { card: Card; at: string } | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

export function Scorecard({ matchId, lastSeq }: { matchId: string; lastSeq: number }) {
  const [card, setCard] = useState<Card | null>(null);
  const [savedAt, setSavedAt] = useState(""); // set when we are showing the saved copy, not a fresh one
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<Card>(`/matches/${matchId}/scorecard`)
      .then((fresh) => {
        if (cancelled) return;
        setCard(fresh);
        setSavedAt("");
        setFailed(false);
        localStorage.setItem(KEY, JSON.stringify({ card: fresh, at: new Date().toISOString() }));
      })
      .catch(() => {
        if (cancelled) return;
        const saved = savedCopy();
        if (saved) {
          setCard(saved.card);
          setSavedAt(new Date(saved.at).toLocaleTimeString());
        } else setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [matchId, lastSeq]);

  if (failed && !card) return <p className="notice" role="alert">We can't load the scorecard right now. It will try again with the next ball.</p>;
  if (!card) return <p className="notice">Loading the scorecard…</p>;

  return (
    <>
      {savedAt && <p className="banner" role="status">You are offline. This is the scorecard saved at {savedAt}.</p>}
      {card.result && <p className="card"><strong>{card.result}</strong></p>}
      {[...card.innings].reverse().map((inn) => (
        <div key={inn.number} className="innings">
          <h2>
            {inn.batting} {inn.runs}/{inn.wickets} <span>({inn.overs} overs, run rate {inn.runRate.toFixed(2)})</span>
          </h2>
          <div className="scroll">
            <table>
              <caption>Batting, innings {inn.number}</caption>
              <thead>
                <tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr>
              </thead>
              <tbody>
                {inn.batters.map((b) => (
                  <tr key={b.name}>
                    <th scope="row">{b.name}<small>{b.out ?? (b.atCrease ? "batting" : "not out")}</small></th>
                    <td><strong>{b.runs}</strong></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><th scope="row">Extras</th><td colSpan={5}>{inn.extras}</td></tr>
              </tfoot>
            </table>
          </div>
          <div className="scroll">
            <table>
              <caption>Bowling, innings {inn.number}</caption>
              <thead>
                <tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr>
              </thead>
              <tbody>
                {inn.bowlers.length === 0 && <tr><td colSpan={5}>No ball bowled yet.</td></tr>}
                {inn.bowlers.map((b) => (
                  <tr key={b.name}>
                    <th scope="row">{b.name}</th>
                    <td>{b.overs}</td><td>{b.runs}</td><td><strong>{b.wickets}</strong></td><td>{b.economy.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </>
  );
}
