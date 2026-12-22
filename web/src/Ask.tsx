// "Ask the match": type or speak a question. The server answers from the saved balls.
import { useState, type FormEvent } from "react";
import { LoginPrompt, type Account } from "./Account.tsx";

const IDEAS = ["Who is the top scorer?", "What is the target?", "Who is batting now?", "What was the last wicket?"];

// Speech recognition is built into some browsers (Chrome, Safari). Where it is missing, the button is not shown.
const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export function Ask({ matchId, account }: { matchId: string; account: Account }) {
  const [question, setQuestion] = useState("");
  const [answers, setAnswers] = useState<{ id: number; question: string; answer: string }[]>([]); // newest first
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);

  async function ask(asked: string, aloud = false) {
    if (!asked.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const { answer } = await account.call(`/matches/${matchId}/ask`, { question: asked });
      setAnswers((old) => [{ id: Date.now(), question: asked, answer }, ...old].slice(0, 10));
      setQuestion("");
      // A spoken question gets a spoken answer.
      if (aloud && "speechSynthesis" in window) speechSynthesis.speak(new SpeechSynthesisUtterance(answer));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    const recognition = new Recognition();
    recognition.lang = "en-IN";
    recognition.onresult = (event: any) => void ask(event.results[0][0].transcript, true);
    recognition.onerror = () => setError("I could not hear that. Please try again, or type your question.");
    recognition.onend = () => setListening(false);
    setError("");
    setListening(true);
    recognition.start();
  }

  if (!account.session) {
    return (
      <>
        <h2>Ask the match</h2>
        <LoginPrompt account={account} to="to ask a question" />
      </>
    );
  }
  return (
    <>
      <h2>Ask the match</h2>
      <form className="row" onSubmit={(event: FormEvent) => { event.preventDefault(); void ask(question); }}>
        <label className="sr-only" htmlFor="question">Your question</label>
        <input id="question" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300}
          placeholder="Ask about the match" autoComplete="off" />
        {Recognition && (
          <button type="button" className={listening ? "mic on" : "mic"} onClick={listen} disabled={busy || listening}
            aria-label={listening ? "Listening" : "Ask by voice"}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V22h2v-3.1A7 7 0 0 0 19 12z" />
            </svg>
          </button>
        )}
        <button disabled={busy || !question.trim()}>{busy ? "…" : "Ask"}</button>
      </form>
      <div className="ideas">
        {IDEAS.map((idea) => <button key={idea} className="choice" onClick={() => void ask(idea)} disabled={busy}>{idea}</button>)}
      </div>
      <p className="sr-only" role="status">{busy ? "Finding the answer" : listening ? "Listening" : ""}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {answers.length === 0 && !busy && <p className="notice">Answers come from this match's ball-by-ball record.</p>}
      <ol className="answers" aria-live="polite">
        {answers.map((a) => (
          <li key={a.id}>
            <b>{a.question}</b>
            <p>{a.answer}</p>
          </li>
        ))}
      </ol>
    </>
  );
}
