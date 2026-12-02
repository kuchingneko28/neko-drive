import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { api } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

interface BulkDeleteDialogProps {
  fileIds: string[];
  status: "active" | "trashed";
  onClose: () => void;
}

export function BulkDeleteDialog({
  fileIds,
  status,
  onClose,
}: BulkDeleteDialogProps) {
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const queryClient = useQueryClient();
  const open = fileIds.length > 0;

  const handleDelete = async () => {
    if (fileIds.length === 0 || inFlight.current) return;
    inFlight.current = true;
    setLoading(true);

    try {
      const results = await Promise.allSettled(
        fileIds.map((fileId) =>
          api.delete(
            status === "active"
              ? `/files/${fileId}`
              : `/files/${fileId}?permanent=true`,
          ),
        ),
      );
      const failed = results.filter((result) => result.status === "rejected");

      if (failed.length > 0) {
        toast.error(
          `${failed.length} of ${fileIds.length} files could not be deleted`,
        );
      } else {
        toast.success(
          status === "active"
            ? `Moved ${fileIds.length} files to trash`
            : `Deleted ${fileIds.length} files permanently`,
        );
      }

      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["system-stats"] });
      onClose();
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(value) => !value && !loading && onClose()}
    >
      <AlertDialogContent className="rounded-xl bg-card">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-base font-semibold">
            {status === "active"
              ? `Move ${fileIds.length} files to trash?`
              : `Delete ${fileIds.length} files forever?`}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-sm text-muted-foreground">
            {status === "active"
              ? "You can restore them later from trash."
              : "This cannot be undone."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            className="rounded-lg text-xs font-medium"
            disabled={loading}
          >
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            className="rounded-lg bg-destructive text-destructive-foreground hover:bg-destructive/90 text-xs font-medium"
            onClick={(event) => {
              event.preventDefault();
              handleDelete();
            }}
            disabled={loading}
          >
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
            {status === "active" ? "Move to Trash" : "Delete Forever"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
