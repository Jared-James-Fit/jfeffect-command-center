import { useState } from "react";
import { cn } from "@/lib/utils";
import { programCover, type CoverProgram } from "@/lib/programs/program-cover";

export function ProgramCover({
  program, className, priority = false,
}: {
  program: CoverProgram;
  className?: string;
  priority?: boolean;
}) {
  const { src, fallback } = programCover(program);
  const [failed, setFailed] = useState<string | null>(null);
  const photo = failed === src ? fallback : src;

  return (
    <div className={cn("aspect-video overflow-hidden bg-muted", className)} aria-hidden="true" data-program-cover>
      <img
        alt=""
        src={photo}
        width={800}
        height={450}
        loading={priority ? "eager" : "lazy"}
        decoding="async"
        className="h-full w-full object-cover object-[50%_35%]"
        onLoad={(event) => { event.currentTarget.dataset.decoded = ""; }}
        onError={() => { if (photo !== fallback) setFailed(src); }}
      />
    </div>
  );
}
