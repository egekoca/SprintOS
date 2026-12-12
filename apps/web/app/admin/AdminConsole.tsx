"use client";

import { useCallback, useState } from "react";

/**
 * The console's one piece of state is a secret, so it lives here and nowhere
 * else: not in a cookie, not in storage, not in the URL. Closing the tab ends
 * the session because there was never a session to end.
 */

interface Day {
  day: string;
  calls: number;
  reports: number;
  refused: number;
  failed: number;
  deep: number;
}

interface Partner {
  label: string;
  created_at: string;
  rate_limit_per_hour: number;
  key_prefix: string;
  calls: number;
  reports: number;
  refused: number;
  failed: number;
  standard: number;
  deep: number;
  last_at: string | null;
  days: Day[];
}

export function AdminConsole() {
  const [secret, setSecret] = useState("");
  const [partners, setPartners] = useState<Partner[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const read = useCallback(
    async (withSecret: string) => {
      setReading(true);
      setProblem(null);

      try {
        const answer = await fetch("/api/admin/api-keys", {
          headers: { authorization: `Bearer ${withSecret}` },
          cache: "no-store",
        });

        if (!answer.ok) {
          const said = (await answer.json().catch(() => null)) as { error?: string } | null;

          setProblem(
            answer.status === 401
              ? "That secret was not accepted."
              : (said?.error ?? `The console could not read the report (HTTP ${answer.status}).`),
          );
          setPartners(null);
          return;
        }

        const { partners: read } = (await answer.json()) as { partners: Partner[] };

        setPartners(read);
      } catch {
        setProblem("The console could not reach the server.");
        setPartners(null);
      } finally {
        setReading(false);
      }
    },
    [],
  );

  if (partners === null) {
    return (
      <section className="evidence-section">
        <header>
          <h2>Unlock</h2>
        </header>

        <p className="evidence-asked">
          The server-only admin secret, the same one the mint is behind. It is
          held in this tab for as long as it is open and written down nowhere.
        </p>

        <form
          className="admin-unlock"
          onSubmit={(event) => {
            event.preventDefault();
            void read(secret);
          }}
        >
          <input
            type="password"
            className="admin-input"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            placeholder="SPRINTOS_ADMIN_SECRET"
            autoComplete="off"
            aria-label="Admin secret"
          />
          <button type="submit" className="admin-button" disabled={reading || secret.trim().length === 0}>
            {reading ? "Reading" : "Read the report"}
          </button>
        </form>

        {problem !== null && <p className="admin-problem">{problem}</p>}
      </section>
    );
  }

  const totals = partners.reduce(
    (sum, one) => ({
      calls: sum.calls + one.calls,
      reports: sum.reports + one.reports,
      refused: sum.refused + one.refused,
      failed: sum.failed + one.failed,
      deep: sum.deep + one.deep,
    }),
    { calls: 0, reports: 0, refused: 0, failed: 0, deep: 0 },
  );

  return (
    <>
      <section className="evidence-section">
        <header>
          <h2>{partners.length === 1 ? "One partner" : `${partners.length} partners`}</h2>
          <button type="button" className="admin-button admin-button-quiet" onClick={() => void read(secret)}>
            {reading ? "Reading" : "Refresh"}
          </button>
        </header>

        {partners.length === 0 ? (
          <p className="evidence-asked">
            No key has been issued yet. Mint one with <code>POST /api/admin/api-keys</code>.
          </p>
        ) : (
          <>
            <p className="evidence-asked">
              {totals.calls} call{totals.calls === 1 ? "" : "s"} in total — {totals.reports} returned a
              report, {totals.refused} were refused, {totals.failed} failed on our side.{" "}
              {totals.deep} asked for a deep review.
            </p>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Partner</th>
                    <th>Calls</th>
                    <th>Reports</th>
                    <th>Refused</th>
                    <th>Failed</th>
                    <th>Deep</th>
                    <th>Per hour</th>
                    <th>Last call</th>
                  </tr>
                </thead>
                <tbody>
                  {partners.map((partner) => (
                    <tr key={partner.key_prefix}>
                      <td>
                        {partner.label}
                        <span className="admin-dim"> · {partner.key_prefix}</span>
                      </td>
                      <td className="tabular">{partner.calls}</td>
                      <td className="tabular">{partner.reports}</td>
                      <td className="tabular">{partner.refused}</td>
                      <td className="tabular">{partner.failed}</td>
                      <td className="tabular">{partner.deep}</td>
                      <td className="tabular">{partner.rate_limit_per_hour}</td>
                      <td className="mono-cell">{partner.last_at ?? "never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {partners
        .filter((partner) => partner.days.length > 0)
        .map((partner) => (
          <section className="evidence-section" key={`${partner.key_prefix}-days`}>
            <header>
              <h2>{partner.label}, by day</h2>
            </header>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Day (UTC)</th>
                    <th>Calls</th>
                    <th>Reports</th>
                    <th>Refused</th>
                    <th>Failed</th>
                    <th>Deep</th>
                  </tr>
                </thead>
                <tbody>
                  {[...partner.days].reverse().map((day) => (
                    <tr key={day.day}>
                      <td className="mono-cell">{day.day}</td>
                      <td className="tabular">{day.calls}</td>
                      <td className="tabular">{day.reports}</td>
                      <td className="tabular">{day.refused}</td>
                      <td className="tabular">{day.failed}</td>
                      <td className="tabular">{day.deep}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
    </>
  );
}
