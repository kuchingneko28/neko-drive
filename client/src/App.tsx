import { DropZone } from "@/components/DropZone";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { FileListView } from "@/components/FileList";
import { AppLayout } from "@/components/layout/AppLayout";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import { TransferWidget } from "@/components/TransferWidget";
import { UnlockScreen } from "@/components/UnlockScreen";
import { Toaster } from "@/components/ui/sonner";
import { UploadWidget } from "@/components/UploadWidget";
import { TransferProvider } from "@/context/TransferContext";
import { useTheme } from "@/hooks/use-theme";
import { api } from "@/lib/api";
import { clearVaultKey, getVaultKey } from "@/lib/vault";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

type Phase = "checking" | "locked" | "unlocked";

function App() {
  const [phase, setPhase] = useState<Phase>(() =>
    getVaultKey() ? "checking" : "locked",
  );
  const [isUploadWidgetOpen, setIsUploadWidgetOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [currentView, setCurrentView] = useState<"active" | "trash">("active");
  const { theme, setTheme } = useTheme();

  useEffect(() => {
    if (phase !== "checking") return;

    let active = true;
    api
      .me()
      .then((me) => {
        if (active) setPhase(me.authenticated ? "unlocked" : "locked");
      })
      .catch(() => {
        if (active) setPhase("locked");
      });

    return () => {
      active = false;
    };
  }, [phase]);

  useEffect(() => {
    const lock = () => {
      clearVaultKey();
      setPhase("locked");
    };
    window.addEventListener("neko:unauthorized", lock);
    return () => window.removeEventListener("neko:unauthorized", lock);
  }, []);

  if (phase === "checking") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (phase === "locked") {
    return (
      <>
        <UnlockScreen onUnlock={() => setPhase("unlocked")} />
        <Toaster theme={theme as "dark" | "light" | "system"} />
      </>
    );
  }

  return (
    <TransferProvider>
      <ErrorBoundary>
        <AppLayout
          currentView={currentView}
          setCurrentView={setCurrentView}
          setIsUploadWidgetOpen={setIsUploadWidgetOpen}
          onOpenSettings={() => setIsSettingsOpen(true)}
          theme={theme}
          setTheme={setTheme}
        >
          <DropZone>
            <FileListView
              status={currentView === "trash" ? "trashed" : "active"}
            />
          </DropZone>
        </AppLayout>

        <TransferWidget hidden={isUploadWidgetOpen} />
        <UploadWidget
          open={isUploadWidgetOpen}
          onOpenChange={setIsUploadWidgetOpen}
        />
        <SettingsDialog
          open={isSettingsOpen}
          onOpenChange={setIsSettingsOpen}
          theme={theme}
          setTheme={setTheme}
        />
        <Toaster theme={theme as "dark" | "light" | "system"} />
      </ErrorBoundary>
    </TransferProvider>
  );
}

export default App;
