import type { ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** One quiet, equal-sized account creation action for every directory header. */
export function AccountAddButton(props: ButtonProps) {
  return <Button {...props} variant="outline" size="sm" className="h-10 w-32 gap-1.5 px-3" />;
}

/** Search always comes first; on a phone the filters occupy their own row. */
export function AccountDirectoryToolbar({ search, onSearch, searchLabel, children }: {
  search: string;
  onSearch: (value: string) => void;
  searchLabel: string;
  children: ReactNode;
}) {
  return (
    <div data-account-directory-toolbar className="sticky top-0 z-20 -mx-3 mb-2 border-b border-border/60 bg-background/95 px-3 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/70 sm:mx-0 sm:rounded-lg sm:border">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full min-w-0 sm:min-w-[14rem] sm:flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={search} onChange={(event) => onSearch(event.target.value)} placeholder={searchLabel + "…"} className="h-11 pl-9 pr-9" aria-label={searchLabel} />
          {search && (
            <button type="button" aria-label="Clear search" onClick={() => onSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
        <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto sm:gap-2">
          {children}
        </div>
      </div>
    </div>
  );
}
