import { useTransfer } from "@/context/TransferContext";
import { formatBytes, formatDuration } from "@/lib/utils";
import { ArrowDown, ArrowUp, Pause, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

export function TransferWidget({ hidden = false }: { hidden?: boolean }) {
  const { upload, download } = useTransfer();
  const isDownload = download.isDownloading && download.mode === "download";
  const isUpload = upload.isUploading || upload.isPaused;
  const isActive = isDownload || isUpload || !!download.isPaused;

  const showDownload = isDownload || (!isUpload && !!download.isPaused);
  const progress = showDownload ? download.progress : upload.progress;
  const fileName = showDownload ? download.fileName : upload.currentFileName;
  const speed = (showDownload ? download.speed : upload.speed) || 0;
  const eta = showDownload ? download.eta : upload.eta;
  const paused = showDownload ? !!download.isPaused : upload.isPaused;

  const cancel = showDownload ? download.cancelDownload : upload.cancelUpload;
  const pause = showDownload ? download.pauseDownload : upload.pauseUpload;
  const resume = showDownload ? download.resumeDownload : upload.resumeUpload;

  if (hidden || !isActive) return null;

  return (
    <div className="fixed bottom-16 md:bottom-4 left-1/2 -translate-x-1/2 z-50">
      <div className="bg-card border border-border/20 shadow-lg rounded-xl flex w-80 max-w-[90vw] overflow-hidden transition-colors hover:bg-secondary animate-in fade-in-0 slide-in-from-bottom-2 duration-300">
        <div className="flex items-center gap-3 px-3 py-2.5 flex-1 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            {paused ? (
              <Pause className="h-3.5 w-3.5 text-warning" />
            ) : showDownload ? (
              <ArrowDown className="h-3.5 w-3.5 text-primary" />
            ) : (
              <ArrowUp className="h-3.5 w-3.5 text-primary" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold truncate">{fileName}</span>
              <span className="text-xs font-bold tabular-nums text-primary shrink-0">
                {progress}%
              </span>
            </div>
            <Progress
              className="h-1 rounded-full bg-secondary/60 mt-1.5"
              value={progress}
            />
            <div className="flex items-center gap-2 mt-1">
              <span className="text-xs text-muted-foreground/50 font-medium">
                {formatBytes(speed)}/s
              </span>
              {eta > 0 && !paused && (
                <span className="text-xs text-muted-foreground/40 font-medium">
                  · {formatDuration(eta)} left
                </span>
              )}
              {paused && (
                <span className="text-xs text-warning font-semibold">
                  Paused
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center pr-1">
          {!paused && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 rounded-lg text-muted-foreground/40 hover:text-foreground hover:bg-secondary/50"
              onClick={pause}
              aria-label="Pause transfer"
              title="Pause"
            >
              <Pause className="h-3.5 w-3.5" />
            </Button>
          )}
          {paused && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 rounded-lg text-muted-foreground/40 hover:text-primary hover:bg-primary/10"
              onClick={resume}
              aria-label="Resume transfer"
              title="Resume"
            >
              <Play className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 rounded-lg text-muted-foreground/40 hover:text-destructive hover:bg-destructive/10"
            onClick={cancel}
            aria-label="Cancel transfer"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
