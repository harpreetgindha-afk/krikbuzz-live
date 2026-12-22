// The realtime test from the brief: 50 fans on one match. Every ball must reach every fan, in order,
// within one second. Then: 50 fans who all join from the start at the same moment.
// Usage:  node scripts/load.mjs https://your-live-link [seconds]      (default: http://localhost:4000, 30 seconds)
const base = (process.argv[2] ?? "http://localhost:4000").replace(/^http/, "ws").replace(/\/$/, "");
const seconds = Number(process.argv[3] ?? 30);
const FANS = 50;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
function check(name, ok, detail) {
  failed ||= !ok;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${detail})`);
}

/** Open `count` fans at once. Each remembers every seq it got and when. */
async function open(count, query) {
  const fans = Array.from({ length: count }, () => ({ got: new Map(), closed: false }));
  await Promise.all(fans.map((fan) => new Promise((ready, fail) => {
    fan.ws = new WebSocket(`${base}/ws?matchId=demo${query}`);
    fan.ws.onopen = ready;
    fan.ws.onerror = () => fail(new Error("a fan could not connect"));
    fan.ws.onclose = () => (fan.closed = true);
    fan.ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "ball") fan.got.set(message.seq, Date.now());
    };
  })));
  return fans;
}
const noGaps = (fan) => { const seqs = [...fan.got.keys()]; return seqs.every((seq, i) => i === 0 || seq === seqs[i - 1] + 1); };

console.log(`${FANS} fans on ${base} for ${seconds} seconds\n`);
const fans = await open(FANS, "");
await sleep(seconds * 1000);

// Only balls that every fan could have seen: after the last fan joined, before we stop.
const firstForAll = Math.max(...fans.map((fan) => Math.min(...fan.got.keys())));
const lastForAll = Math.min(...fans.map((fan) => Math.max(...fan.got.keys())));
const common = []; for (let seq = firstForAll; seq <= lastForAll; seq++) common.push(seq);
const spreads = common.map((seq) => { const times = fans.map((fan) => fan.got.get(seq)); return Math.max(...times) - Math.min(...times); });
const arrivals = common.map((seq) => fans[0].got.get(seq));
const gaps = arrivals.slice(1).map((time, i) => time - arrivals[i]);

check("every fan got every ball", fans.every((fan) => common.every((seq) => fan.got.has(seq))), `${common.length} balls x ${FANS} fans`);
check("in order, with none missed", fans.every(noGaps), "seq always goes up by one");
check("slowest fan within 1 second of the fastest, on every ball", Math.max(...spreads) < 1000, `worst ${Math.max(...spreads)} ms, typical ${spreads.sort((a, b) => a - b)[Math.floor(spreads.length / 2)]} ms`);
check("a ball at least every 3 seconds", Math.max(...gaps) <= 3000, `longest gap ${Math.max(...gaps)} ms`);
check("the server closed no connection", fans.every((fan) => !fan.closed), `${fans.filter((fan) => fan.closed).length} closed`);
fans.forEach((fan) => fan.ws.close());

// 50 fans join from the very start at the same moment: a lot of catching up at once.
const began = Date.now();
const late = await open(FANS, "&since=0");
const newest = Math.max(...fans[0].got.keys());
while (Date.now() - began < 10_000 && !late.every((fan) => fan.got.has(newest))) await sleep(20);
const took = Date.now() - began;
check("50 fans joining with since=0 all catch up", late.every((fan) => fan.got.has(newest) && noGaps(fan)), `${late[0].got.size} balls each, ${took} ms including connecting`);
late.forEach((fan) => fan.ws.close());

console.log(failed ? "\nFAILED" : "\nAll passed");
process.exit(failed ? 1 : 0);
