import { useDownload } from "@/hooks/use-download";
import { useUpload } from "@/hooks/use-upload";
import { createContext, useContext, type ReactNode } from "react";

interface TransferContextType {
  upload: ReturnType<typeof useUpload>;
  download: ReturnType<typeof useDownload>;
}

const TransferContext = createContext<TransferContextType | null>(null);

export function TransferProvider({ children }: { children: ReactNode }) {
  const upload = useUpload();
  const download = useDownload();

  return (
    <TransferContext.Provider value={{ upload, download }}>
      {children}
    </TransferContext.Provider>
  );
}

export function useTransfer() {
  const context = useContext(TransferContext);
  if (!context) {
    throw new Error("useTransfer must be used within a TransferProvider");
  }
  return context;
}
