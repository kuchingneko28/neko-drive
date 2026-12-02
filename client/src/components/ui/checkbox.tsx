import * as React from "react";
import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

function Checkbox({
  className,
  indeterminate = false,
  ...props
}: React.ComponentProps<"input"> & { indeterminate?: boolean }) {
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <span
      className={cn(
        "relative inline-flex h-4 w-4 shrink-0 items-center justify-center",
        className,
      )}
    >
      <input
        ref={inputRef}
        type="checkbox"
        data-state={indeterminate ? "indeterminate" : undefined}
        className="peer h-4 w-4 cursor-pointer appearance-none rounded-[4px] border border-border bg-background transition-colors hover:border-primary/60 checked:border-primary checked:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40"
        {...props}
      />
      {indeterminate ? (
        <Minus
          strokeWidth={3}
          className="pointer-events-none absolute inset-0 m-auto h-3 w-3 text-primary-foreground"
        />
      ) : (
        <Check
          strokeWidth={3}
          className="pointer-events-none absolute inset-0 m-auto h-3 w-3 scale-75 text-primary-foreground opacity-0 transition-[opacity,transform] peer-checked:scale-100 peer-checked:opacity-100"
        />
      )}
    </span>
  );
}

export { Checkbox };
