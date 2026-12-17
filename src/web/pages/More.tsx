import { Link } from "react-router";
import { MyNameLink } from "../components/MyName";
import { useSession } from "../session";

export function MorePage() {
  const { isAdmin, isOwner, signOut, user } = useSession();
  const links = [
    { to: "/expenses", label: "Expenses", note: "Ground payments and balls" },
    { to: "/settings", label: "Settings", note: isAdmin ? "Fees, UPI, join link, starting balances" : "Fees and where payments go" },
    ...(isAdmin ? [{ to: "/audit", label: "Audit log", note: "Every change admins made" }] : []),
    ...(isOwner ? [{ to: "/members", label: "Members and roles", note: "Make or remove admins" }] : []),
  ];
  return (
    <div>
      <h1 className="mb-6 text-4xl">More</h1>
      <ul className="panel">
        {links.map((l) => (
          <li key={l.to} className="border-t border-line first:border-t-0">
            <Link to={l.to} className="block px-4 py-4 hover:bg-pavilion">
              <span className="font-display text-2xl font-semibold">{l.label}</span>
              <span className="block text-muted">{l.note}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-8 panel px-4 py-4">
        <p className="text-muted">Signed in as {user?.email}</p>
        <MyNameLink />
        <button className="btn btn-secondary mt-3" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
      <p className="mt-6">
        <a href="/privacy" className="text-muted underline">
          Privacy policy
        </a>
      </p>
    </div>
  );
}
