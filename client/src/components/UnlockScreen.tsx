import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { setVaultKey } from "@/lib/vault";
import { ArrowRight, Loader2, Lock } from "lucide-react";
import { useState } from "react";

export function UnlockScreen({ onUnlock }: { onUnlock: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!password || busy) return;

    setBusy(true);
    setError("");
    try {
      await api.login(password);
      setVaultKey(password);
      onUnlock();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unlock failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm animate-in fade-in-0 slide-in-from-bottom-2 duration-300">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-12 h-12 rounded-2xl bg-primary flex items-center justify-center mb-4">
            <Lock className="h-5 w-5 text-primary-foreground" />
          </div>
          <h1 className="text-lg font-bold tracking-tight">Neko Drive</h1>
          <p className="text-xs text-muted-foreground/60 mt-1">
            Enter your vault password to unlock
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-border/30 bg-card p-5 space-y-3 shadow-sm"
        >
          <Input
            type="password"
            autoFocus
            autoComplete="current-password"
            placeholder="Vault password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="h-10"
          />
          {error && (
            <p className="text-xs font-medium text-destructive">{error}</p>
          )}
          <Button
            type="submit"
            disabled={busy || !password}
            className="w-full h-10 gap-2"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
            Unlock
          </Button>
          <p className="text-[11px] leading-relaxed text-muted-foreground/50 text-center">
            Use the <code className="font-mono">API_SECRET</code> from your
            server <code className="font-mono">.env</code>. It is kept in this
            tab and never stored on the server.
          </p>
        </form>
      </div>
    </div>
  );
}
