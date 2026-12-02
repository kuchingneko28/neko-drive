import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { processUpload } from "../lib/transfer-manager";

export type UploadStatus = "queued" | "uploading" | "done" | "error" | "paused";

export interface UploadItem {
  key: string;
  file: File;
  name: string;
  size: number;
  status: UploadStatus;
  progress: number;
  speed: number;
  error?: string;
}

interface UploadState {
  status: "idle" | "uploading" | "paused" | "success" | "error";
  items: UploadItem[];
  progress: number;
  currentFileName?: string;
  totalSize: number;
  uploadedBytes: number;
  speed: number;
  eta: number;
  totalFiles: number;
  currentFileIndex: number;
  totalChunks: number;
  uploadedChunks: number;
}

function idleState(): UploadState {
  return {
    status: "idle",
    items: [],
    progress: 0,
    totalSize: 0,
    uploadedBytes: 0,
    speed: 0,
    eta: 0,
    totalFiles: 0,
    currentFileIndex: 0,
    totalChunks: 0,
    uploadedChunks: 0,
  };
}

function makeItems(files: File[]): UploadItem[] {
  return files.map((file, index) => ({
    key: `${index}-${file.name}-${file.size}-${file.lastModified}`,
    file,
    name: file.name,
    size: file.size,
    status: "queued",
    progress: 0,
    speed: 0,
  }));
}

export function useUpload() {
  const queryClient = useQueryClient();
  const [upload, setUpload] = useState<UploadState>(idleState);

  const abortControllerRef = useRef<AbortController | null>(null);
  const itemsRef = useRef<UploadItem[]>([]);
  const encryptRef = useRef(true);
  const runningRef = useRef(false);

  const applyItems = useCallback(
    (items: UploadItem[], patch: Partial<UploadState> = {}) => {
      itemsRef.current = items;

      setUpload((prev) => {
        const totalSize = items.reduce((sum, item) => sum + item.size, 0);
        const uploadedBytes = items.reduce(
          (sum, item) => sum + (item.size * item.progress) / 100,
          0,
        );
        const activeIndex = items.findIndex(
          (item) => item.status === "uploading",
        );
        const active = activeIndex >= 0 ? items[activeIndex] : null;

        return {
          ...prev,
          ...patch,
          items,
          totalSize,
          uploadedBytes,
          totalFiles: items.length,
          progress: totalSize
            ? Math.min(99, Math.round((uploadedBytes / totalSize) * 100))
            : 0,
          currentFileName: active?.name,
          currentFileIndex:
            activeIndex >= 0 ? activeIndex : prev.currentFileIndex,
          speed: active?.speed ?? prev.speed,
        };
      });
    },
    [],
  );

  const runQueue = useCallback(
    async (items: UploadItem[], shouldEncrypt: boolean) => {
      if (runningRef.current) return;

      runningRef.current = true;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setUpload((prev) => ({
        ...prev,
        status: "uploading",
        items,
        totalFiles: items.length,
      }));

      let hadError = false;

      try {
        for (let index = 0; index < items.length; index++) {
          if (controller.signal.aborted) break;

          const item = items[index];
          if (item.status === "done") continue;

          items[index] = {
            ...item,
            status: "uploading",
            error: undefined,
          };
          applyItems([...items], {
            status: "uploading",
            eta: 0,
            totalChunks: 0,
            uploadedChunks: 0,
          });

          try {
            await processUpload({
              file: item.file,
              shouldEncrypt,
              isLast: index === items.length - 1,
              signal: controller.signal,
              onProgress: (
                progress,
                speed,
                eta,
                uploadedChunks,
                totalChunks,
              ) => {
                items[index] = { ...items[index], progress, speed };
                applyItems([...items], {
                  eta,
                  uploadedChunks: uploadedChunks ?? 0,
                  totalChunks: totalChunks ?? 0,
                });
              },
            });

            items[index] = {
              ...items[index],
              status: "done",
              progress: 100,
              speed: 0,
            };
            applyItems([...items]);
          } catch (error: unknown) {
            if (controller.signal.aborted) {
              if (controller.signal.reason === "pause") {
                items[index] = {
                  ...items[index],
                  status: "paused",
                  speed: 0,
                };
                applyItems([...items], { status: "paused" });
              }
              break;
            }

            hadError = true;
            items[index] = {
              ...items[index],
              status: "error",
              speed: 0,
              error: error instanceof Error ? error.message : "Upload failed",
            };
            applyItems([...items]);
          }
        }
      } finally {
        runningRef.current = false;
        abortControllerRef.current = null;
      }

      if (controller.signal.aborted) {
        if (controller.signal.reason === "pause") {
          setUpload((prev) => ({ ...prev, status: "paused", speed: 0 }));
        }
        return;
      }

      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["system-stats"] });

      if (hadError) {
        setUpload((prev) => ({ ...prev, status: "error" }));
        toast.error("Some files failed to upload");
        return;
      }

      setUpload((prev) => ({
        ...prev,
        status: "success",
        progress: 100,
        speed: 0,
        eta: 0,
      }));
      toast.success(
        `${items.length} ${items.length === 1 ? "file" : "files"} uploaded successfully!`,
      );

      setTimeout(() => {
        setUpload((prev) => (prev.status === "success" ? idleState() : prev));
      }, 3000);
    },
    [applyItems, queryClient],
  );

  const uploadFiles = useCallback(
    async (files: File[], shouldEncrypt: boolean = true) => {
      if (runningRef.current) {
        toast.info("An upload is already running");
        return;
      }
      if (files.length === 0) return;

      const items = makeItems(files);
      encryptRef.current = shouldEncrypt;
      itemsRef.current = items;
      setUpload({
        ...idleState(),
        status: "uploading",
        items,
        totalFiles: files.length,
        totalSize: files.reduce((sum, file) => sum + file.size, 0),
      });

      await runQueue(items, shouldEncrypt);
    },
    [runQueue],
  );

  const startUpload = useCallback(
    (file: File, shouldEncrypt: boolean = true) => {
      return uploadFiles([file], shouldEncrypt);
    },
    [uploadFiles],
  );

  const pauseUpload = useCallback(() => {
    abortControllerRef.current?.abort("pause");
  }, []);

  const resumeUpload = useCallback(() => {
    if (runningRef.current) return;
    const items = itemsRef.current;
    if (
      !items.some(
        (item) =>
          item.status === "paused" ||
          item.status === "error" ||
          item.status === "queued",
      )
    ) {
      return;
    }
    void runQueue(items, encryptRef.current);
  }, [runQueue]);

  const retryUpload = useCallback(
    (key?: string) => {
      if (runningRef.current) return;
      const items = itemsRef.current.map((item) => {
        if (item.status !== "error") return item;
        if (key && item.key !== key) return item;
        return { ...item, status: "queued" as const, error: undefined };
      });
      if (!items.some((item) => item.status === "queued")) return;
      void runQueue(items, encryptRef.current);
    },
    [runQueue],
  );

  const cancelUpload = useCallback(async () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    itemsRef.current = [];
    setUpload(idleState());
  }, []);

  const clearUpload = useCallback(() => {
    if (runningRef.current) return;
    itemsRef.current = [];
    setUpload(idleState());
  }, []);

  const cleanAbandoned = useCallback(async () => {
    try {
      const res = await api.delete("/upload/file/pending/all");
      if (res) {
        toast.success("Abandoned uploads cleared!");
        queryClient.invalidateQueries({ queryKey: ["system-stats"] });
      }
    } catch {
      toast.error("Failed to clear abandoned uploads");
    }
  }, [queryClient]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (upload.status === "uploading") {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [upload.status]);

  return {
    uploadFiles,
    startUpload,
    pauseUpload,
    resumeUpload,
    retryUpload,
    cancelUpload,
    isUploading: upload.status === "uploading",
    isPaused: upload.status === "paused",
    status: upload.status,
    items: upload.items,
    progress: upload.progress,
    speed: upload.speed,
    eta: upload.eta,
    totalFiles: upload.totalFiles,
    currentFileIndex: upload.currentFileIndex,
    currentFileName: upload.currentFileName,
    totalChunks: upload.totalChunks,
    uploadedChunks: upload.uploadedChunks,
    uploadedBytes: upload.uploadedBytes,
    upload,
    clearUpload,
    cleanAbandoned,
  };
}
