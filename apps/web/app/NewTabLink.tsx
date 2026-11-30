import type { ReactNode } from "react";

/**
 * A link to another site that opens in a new tab (M16.2's feedback links), saying so to screen
 * readers. `noopener` keeps the new page from reaching this one; `noreferrer` keeps this page's
 * address, which can be a private repo's, out of the request.
 */
export function NewTabLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}
