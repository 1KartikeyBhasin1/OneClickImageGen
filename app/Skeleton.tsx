import PlansTop from "./PlansTop.tsx";

/**
 * What a page shows while its data loads: the real top bar, then grey blocks
 * in the shape of the page that is coming, so nothing jumps when it arrives.
 * Used by each route's loading.tsx. Screen readers hear "Loading …" once.
 */

type Kind = "plans" | "tasks" | "reports" | "studio" | "run";

const NAME: Record<Kind, string> = {
  plans: "monthly plans",
  tasks: "the to-do",
  reports: "the reports",
  studio: "the image studio",
  run: "the run",
};

const TAB: Record<Kind, "plans" | "tasks" | "reports" | "studio"> = {
  plans: "plans",
  tasks: "tasks",
  reports: "reports",
  studio: "studio",
  run: "studio",
};

function Bar({ w, h = 12, className = "" }: { w: string; h?: number; className?: string }) {
  return <span className={`sk-bar ${className}`} style={{ width: w, height: h }} />;
}

function Hero({ action = true }: { action?: boolean }) {
  return (
    <div className="sk-hero">
      <div className="sk-stack">
        <Bar w="180px" h={10} />
        <Bar w="min(320px, 70%)" h={38} />
        <Bar w="min(520px, 90%)" />
      </div>
      {action ? <Bar w="170px" h={42} className="sk-round" /> : null}
    </div>
  );
}

function Stats({ n }: { n: number }) {
  return (
    <div className="sk-stats" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="sk-stack">
          <Bar w="60%" h={10} />
          <Bar w="40%" h={24} />
        </div>
      ))}
    </div>
  );
}

function Card({ lines = 4 }: { lines?: number }) {
  return (
    <div className="sk-card">
      <div className="sk-row">
        <span className="sk-bar sk-dot" />
        <div className="sk-stack" style={{ flex: 1 }}>
          <Bar w="55%" h={16} />
          <Bar w="80%" h={10} />
        </div>
      </div>
      {Array.from({ length: lines }, (_, i) => (
        <Bar key={i} w={`${90 - i * 12}%`} />
      ))}
      <div className="sk-row">
        <Bar w="96px" h={34} className="sk-round" />
        <Bar w="96px" h={34} className="sk-round" />
      </div>
    </div>
  );
}

function Body({ kind }: { kind: Kind }) {
  if (kind === "reports") {
    return (
      <>
        <Hero />
        <Stats n={5} />
        <div className="sk-card sk-table">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="sk-row sk-line">
              <Bar w="28%" h={14} />
              <Bar w="12%" />
              <Bar w="10%" />
              <Bar w="10%" />
              <Bar w="10%" />
            </div>
          ))}
        </div>
      </>
    );
  }
  if (kind === "studio" || kind === "run") {
    return (
      <>
        <Hero action={false} />
        <div className="sk-grid">
          {Array.from({ length: kind === "run" ? 4 : 2 }, (_, i) => (
            <Card key={i} lines={kind === "run" ? 3 : 5} />
          ))}
        </div>
      </>
    );
  }
  return (
    <>
      <Hero />
      <Stats n={4} />
      <div className="sk-grid">
        {Array.from({ length: 6 }, (_, i) => (
          <Card key={i} lines={kind === "tasks" ? 2 : 4} />
        ))}
      </div>
    </>
  );
}

export default function Skeleton({ kind }: { kind: Kind }) {
  const studio = kind === "studio" || kind === "run";
  return (
    <div className={studio ? "st" : "pl"}>
      <PlansTop active={TAB[kind]} />
      <main className="pl-main sk" aria-busy="true">
        <p className="sk-sr" role="status">
          Loading {NAME[kind]}…
        </p>
        <div aria-hidden="true">
          <Body kind={kind} />
        </div>
      </main>
    </div>
  );
}
