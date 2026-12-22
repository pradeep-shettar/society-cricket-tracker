import type { ReactNode } from "react";
import type { Block, Inline } from "../markdown";

function InlineContent({ parts }: { parts: Inline[] }): ReactNode {
  return parts.map((p, i) => {
    switch (p.kind) {
      case "text":
        return p.text;
      case "strong":
        return (
          <strong key={i} className="font-semibold">
            <InlineContent parts={p.children} />
          </strong>
        );
      case "code":
        return (
          <code key={i} className="rounded bg-pavilion px-1">
            {p.text}
          </code>
        );
      case "link": {
        const external = p.href.startsWith("https://");
        return (
          <a
            key={i}
            href={p.href}
            className="font-semibold text-outfield underline underline-offset-2"
            {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            <InlineContent parts={p.children} />
          </a>
        );
      }
    }
  });
}

/** Renders parsed Markdown as plain React elements (no HTML is ever injected). */
export function Markdown({ blocks }: { blocks: Block[] }) {
  return (
    <div className="guide">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "heading":
            if (b.level <= 2) return <h2 key={i} id={b.id} className="mt-10 mb-3 scroll-mt-4 text-3xl">{b.text}</h2>;
            return <h3 key={i} id={b.id} className="mt-6 mb-2 scroll-mt-4 text-xl">{b.text}</h3>;
          case "paragraph":
            return (
              <p key={i} className="mb-3 max-w-prose leading-relaxed">
                <InlineContent parts={b.content} />
              </p>
            );
          case "list": {
            const items = b.items.map((item, j) => (
              <li key={j} className="mb-1.5 pl-1 leading-relaxed">
                <InlineContent parts={item} />
              </li>
            ));
            return b.ordered ? (
              <ol key={i} className="mb-4 max-w-prose list-decimal pl-6">{items}</ol>
            ) : (
              <ul key={i} className="mb-4 max-w-prose list-disc pl-6">{items}</ul>
            );
          }
          case "table":
            return (
              <div key={i} className="panel mb-5 overflow-x-auto">
                <table className="w-full border-collapse text-left text-[15px]">
                  <thead>
                    <tr>
                      {b.header.map((h, j) => (
                        <th key={j} scope="col" className="border-b border-line px-3 py-2 align-bottom font-semibold">
                          <InlineContent parts={h} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r} className="border-b border-line last:border-0">
                        {row.map((cell, j) => (
                          <td key={j} className={`px-3 py-2 align-top leading-snug ${j === 0 ? "font-semibold" : ""}`}>
                            <InlineContent parts={cell} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
