import { AdminConsole } from "./AdminConsole";

/**
 * Who we are the AI behind, and how much of it they are using.
 *
 * SprintOS sells a review API to other platforms, and until now the only way
 * to answer "which partners are integrated and how much traffic is coming
 * from them" was to read a blob store by hand. This is that question as a
 * page.
 *
 * Two things it deliberately does not do.
 *
 * It holds no session. The admin secret is typed in, kept in memory for as
 * long as the tab is open, and sent as a bearer token on each read — no
 * cookie, no localStorage, nothing a later visitor to the same browser
 * inherits. For a console that one operator opens occasionally, a session is
 * a credential lying around rather than a convenience.
 *
 * And it reports traffic, never content. `docs/REVIEW-API.md` promises that
 * no submission, rubric or evidence link is stored anywhere, which is what
 * lets a partner point this at private hackathon entries at all. A usage
 * report is not a reason to weaken that, so what is counted is calls, days
 * and outcomes — and nothing about what any of them said.
 */

export const metadata = {
  title: "SprintOS — partner API console",
  description: "Which platforms hold a Review API key, and what their traffic looks like.",
};

/* Read per request: the numbers are the point, and a cached page would show
   an operator a report from whenever it was last built. */
export const dynamic = "force-dynamic";

export default function AdminPage() {
  return (
    <div className="shell evidence-page">
      <header className="evidence-head">
        <p className="eyebrow">Internal · Review API</p>
        <h1>Partner API console</h1>
        <p className="evidence-lede">
          Every platform holding a Review API key, what it has sent, and how
          those calls ended. Traffic only — no submission, rubric or evidence
          link is stored anywhere, so none of it can be shown here.
        </p>
      </header>

      <AdminConsole />
    </div>
  );
}
