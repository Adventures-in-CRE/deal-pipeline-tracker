import "@fontsource-variable/hanken-grotesk/wght.css";
import "./styles.css";
import { WarningCircle } from "@phosphor-icons/react";
import { Component, StrictMode, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Link, Route, Switch, useLocation } from "wouter";
import { useResource, type Person } from "./api.ts";
import { AddDeal } from "./pages/AddDeal.tsx";
import { DealPage } from "./pages/Deal.tsx";
import { DuplicatePage } from "./pages/Duplicate.tsx";
import { PipelinePage } from "./pages/Pipeline.tsx";
import { ReviewPage } from "./pages/Review.tsx";
import { StatusPage } from "./pages/Status.tsx";
import { Button, NotFound } from "./ui.tsx";
import { dismiss, pageOpened, useWarnings } from "./warnings.ts";

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    return this.state.failed
      ? <div className="page"><h1>Page Unavailable</h1><p className="after">Nothing was changed.</p><p className="after"><Button onClick={() => location.reload()}>Reload</Button></p></div>
      : this.props.children;
  }
}

/** Warnings from the last saves. In view wherever the page is scrolled, until dismissed or the page is left. */
function Warnings() {
  const list = useWarnings();
  return (
    <div className="warnings" role="status">
      {list.length > 0 && <div className="notice warn"><WarningCircle weight="fill" aria-hidden /><div>{list.map((w) => <p key={w}>{w}</p>)}</div><Button small onClick={() => { dismiss(); document.getElementById("main")?.focus({ preventScroll: true }); }}>Dismiss</Button></div>}
    </div>
  );
}

/** True while the browser's Back or Forward is being handled. */
let goingBack = false;
addEventListener("popstate", () => { goingBack = true; setTimeout(() => { goingBack = false; }); });

function App() {
  const [path] = useLocation();
  // A new page opens at its top, where its warnings are. Back keeps the place the browser remembers.
  useLayoutEffect(() => { pageOpened(); if (!goingBack) window.scrollTo(0, 0); }, [path]);
  const me = useResource<Person>("/api/me");
  const pipeline = path === "/pipeline" || path === "/add" || /^\/deals\/[^/]+$/.test(path);
  const at = (on: boolean) => ({ "aria-current": on ? ("page" as const) : undefined });
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <nav aria-label="Main">
        <p className="firm">A.CRE Industrial Partners</p>
        <Link href="/" {...at(!pipeline)}>Deal Status</Link>
        <Link href="/pipeline" {...at(pipeline)}>Pipeline</Link>
        <span className="who">{me.data?.name}</span>
      </nav>
      <main id="main" tabIndex={-1}>
        <Warnings />
        <Boundary key={path}>
          <Switch>
            <Route path="/" component={StatusPage} />
            <Route path="/pipeline" component={PipelinePage} />
            <Route path="/add" component={AddDeal} />
            <Route path="/deals/:id">{(p) => <DealPage id={p.id} />}</Route>
            <Route path="/deals/:id/requests/:requestId">{(p) => <ReviewPage id={p.id} requestId={p.requestId} />}</Route>
            <Route path="/duplicates/:id">{(p) => <DuplicatePage id={p.id} />}</Route>
            <Route component={NotFound} />
          </Switch>
        </Boundary>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
