import type { LocationPinData } from "../types.js";
import { companyJobsHref, roleHref } from "../router.js";
import { formatSalary } from "../format.js";
import FreshnessTag from "./FreshnessTag.js";
import RepostTag from "./RepostTag.js";
import GhostTag from "./GhostTag.js";
import MarketPayTag from "./MarketPayTag.js";
import type { PayRanker } from "../payRank.js";

interface CompanyPanelProps {
  pin: LocationPinData | null;
  onClose: () => void;
  payRank?: PayRanker | null;
}

export default function CompanyPanel({ pin, onClose, payRank }: CompanyPanelProps) {
  if (!pin) return null;

  const location = [pin.city, pin.state].filter(Boolean).join(", ") || "Location unknown";
  // Roles with no office of their own, shown here only because this pin is
  // their company's dominant location -- called out separately so it's
  // clear they aren't actually based in this city (see types.ts).
  const remoteCount = pin.roles.filter((role) => role.isRemote).length;

  return (
    <aside className="company-panel">
      <div className="company-panel-header">
        <div>
          <h2>
            <a href={companyJobsHref(pin.companySlug)} title={`All ${pin.companyName} jobs`}>
              {pin.companyName}
            </a>
          </h2>
          <p className="company-panel-location">{location}</p>
        </div>
        <button className="company-panel-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>

      <p className="company-panel-role-count">
        {pin.roleCount} open Product Manager {pin.roleCount === 1 ? "role" : "roles"} in {location}
        {remoteCount > 0 && ` (${remoteCount} remote)`}
      </p>

      <ul className="role-list">
        {pin.roles.map((role) => {
          const salary = formatSalary(role.salaryMin, role.salaryMax, role.salaryCurrency, role.salaryPeriod);
          return (
            <li key={role.id} className="role-item">
              <div className="role-title-row">
                <a href={roleHref(pin.companySlug, role.id)} className="role-title">
                  {role.title}
                </a>
                {role.url && (
                  <a
                    href={role.url}
                    target="_blank"
                    rel="noreferrer"
                    className="role-external"
                    aria-label={`Open the original posting for ${role.title}`}
                    title="Original posting"
                  >
                    ↗
                  </a>
                )}
              </div>
              <div className="role-meta">
                <FreshnessTag role={role} />
                <RepostTag repostedFrom={role.repostedFrom} />
                <GhostTag role={role} />
                <MarketPayTag rank={payRank?.(role) ?? null} />
                {role.isRemote && (
                  <span
                    className="role-remote-badge"
                    title={`No office of its own -- shown here because it's ${pin.companyName}'s dominant location`}
                  >
                    Remote
                  </span>
                )}
                {role.location && <span>{role.location}</span>}
                {salary && (
                  <span className="role-salary" title="From the posting, not estimated">
                    {salary}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <a className="company-panel-all" href={companyJobsHref(pin.companySlug)}>
        See all {pin.companyName} jobs →
      </a>
    </aside>
  );
}
