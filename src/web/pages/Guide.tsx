import { useMemo, useState } from "react";
import adminGuide from "../guides/admin.md?raw";
import userGuide from "../guides/user.md?raw";
import { Markdown } from "../components/Markdown";
import { parseMarkdown } from "../markdown";
import { useSession } from "../session";

type Which = "user" | "admin";

/**
 * How to use the app. Members see the user guide; admins (and the owner) see
 * the admin guide first, and can switch to the user guide to see what members see.
 */
export function GuidePage() {
  const { isAdmin } = useSession();
  const [chosen, setChosen] = useState<Which>("admin");
  const which: Which = isAdmin ? chosen : "user";
  const blocks = useMemo(() => parseMarkdown(which === "admin" ? adminGuide : userGuide), [which]);
  const sections = blocks.filter((b) => b.kind === "heading" && b.level === 2);
  // The opening line introduces the guide, so it goes above the list of sections.
  const [lead, rest] = blocks[0]?.kind === "paragraph" ? [blocks.slice(0, 1), blocks.slice(1)] : [[], blocks];

  return (
    <div>
      <h1 className="text-4xl">{isAdmin ? (which === "admin" ? "Admin guide" : "User guide") : "Guide"}</h1>
      {isAdmin && (
        <div role="radiogroup" aria-label="Which guide" className="mt-4 inline-flex rounded-lg border border-line bg-white p-1">
          {(
            [
              ["admin", "Admin guide"],
              ["user", "User guide"],
            ] as [Which, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={which === value}
              onClick={() => setChosen(value)}
              className={`rounded-md px-4 py-2 font-semibold ${which === value ? "bg-outfield text-white" : "text-ink hover:bg-pavilion"}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="mt-5">
        <Markdown blocks={lead} />
      </div>
      <nav aria-label="On this page" className="mb-2">
        <p className="text-sm text-muted">On this page</p>
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {sections.map((s) =>
            s.kind === "heading" ? (
              <li key={s.id}>
                <a href={`#${s.id}`} className="font-semibold text-outfield underline underline-offset-2">
                  {s.text}
                </a>
              </li>
            ) : null,
          )}
        </ul>
      </nav>
      <Markdown blocks={rest} />
    </div>
  );
}
