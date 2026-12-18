"use client";

import React, { useCallback, useState, useEffect } from "react";
import Link from "next/link";
import TransportationRentPanel from "@/components/TransportationRentPanel";
import { useAppAuth } from "@/components/AuthGate";
import { supabase } from "@/lib/supabase";
import { subscribeToProductChanges } from "@/lib/subscribe-to-product-changes";
import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

interface Party {
  id: string;
  name: string;
  code?: string | null;
}

interface Product {
  id: string;
  product_name: string;
  party_id: string;
}

type MasterDataDraft =
  | { kind: "party"; id?: string; name: string; code: string }
  | { kind: "product"; id?: string; name: string; partyId: string };

interface InventoryLog {
  id: string;
  action_type: "IN" | "OUT";
  party_name: string;
  product_name?: string;
  component_type: string;
  quantity: number;
  remarks: string;
  created_at: string;
  carton_count?: number | null;
  carton_name?: string | null;
}

interface StockBalance {
  id: string;
  party_id?: string;
  party_name: string;
  product_id?: string;
  product_name?: string;
  component_type: string;
  quantity: number;
  carton_count?: number | null;
  carton_name?: string | null;
}

interface ProductBomCapacity {
  product_id: string;
  component_type: string;
  ml_capacity: number | null;
  capacity_unit: "ML" | "GM" | null;
}

interface PdfDocument {
  id: string;
  name: string;
  size: number;
  url: string;
  storagePath: string;
  uploadedAt: string;
}

interface PdfTableData {
  columns: string[];
  rows: Record<string, string>[];
  outputColumns: string[];
  outputRows: Record<string, string>[];
  filters: Record<string, string>;
  reportTitle: string | null;
  brandName: string | null;
  reportDetails: Record<string, string>;
}

type ExportCell = string | number | null;
type ExportRow = Record<string, ExportCell>;

const parsePdfQuantity = (value: string) => {
  const normalizedValue = value.trim();
  const match = normalizedValue.match(/[-+]?\d[\d,.]*(?:\.\d+)?/);
  if (!match) return null;
  const number = Number(match[0].replace(/,/g, ""));
  if (!Number.isFinite(number)) return null;
  const unitMatch = normalizedValue.match(/kg|gm|g|pc|pcs|l|ltr|litre|liter/i);
  return {
    number,
    unit: unitMatch?.[0]
      ? unitMatch[0].toLowerCase() === "g"
        ? "g"
        : unitMatch[0].toLowerCase() === "gm"
          ? "gm"
          : unitMatch[0].toLowerCase()
      : "",
  };
};

const getPdfQuantityTotal = (
  rows: Record<string, string>[],
  quantityColumn: string | undefined
) => {
  if (!quantityColumn) return "";
  const totals = new Map<string, number>();
  rows.forEach((row) => {
    const parsed = parsePdfQuantity(row[quantityColumn] ?? "");
    if (!parsed) return;
    const unit = parsed.unit || "units";
    totals.set(unit, (totals.get(unit) ?? 0) + parsed.number);
  });
  return Array.from(totals.entries())
    .map(([unit, total]) => {
      const formatted = total.toLocaleString("en-US", {
        minimumFractionDigits: unit === "kg" || unit === "g" || unit === "gm" ? 3 : 0,
        maximumFractionDigits: 3,
      });
      return `${formatted} ${unit}`;
    })
    .join(" + ");
};

const isManufacturingOrExpiryColumn = (column: string) =>
  /\bmfg\b|\bexp\b|\bmanufactur(?:e|ed|ing)?\b|\bexpir(?:y|ation|es)?\b/i.test(column);

const formatMonthYear = (value: string) => {
  const normalizedValue = value.trim();
  const format = (month: number, year: string) =>
    month >= 1 && month <= 12 ? `${String(month).padStart(2, "0")}/${year}` : normalizedValue;

  const yearFirstMatch = normalizedValue.match(
    /\b((?:19|20)\d{2})[-/.](\d{1,2})(?:[-/.]\d{1,2})?\b/
  );
  if (yearFirstMatch) return format(Number(yearFirstMatch[2]), yearFirstMatch[1]);

  const monthYearMatch = normalizedValue.match(/\b(\d{1,2})[-/.]((?:19|20)\d{2})\b/);
  if (monthYearMatch) return format(Number(monthYearMatch[1]), monthYearMatch[2]);

  const dayMonthYearMatch = normalizedValue.match(
    /\b(\d{1,2})[-/.](\d{1,2})[-/.]((?:19|20)\d{2})\b/
  );
  if (dayMonthYearMatch) {
    const first = Number(dayMonthYearMatch[1]);
    const second = Number(dayMonthYearMatch[2]);
    const month = first > 12 ? second : second > 12 ? first : second;
    return format(month, dayMonthYearMatch[3]);
  }

  const parsedDate = Date.parse(normalizedValue);
  if (!Number.isNaN(parsedDate)) {
    const date = new Date(parsedDate);
    return format(date.getUTCMonth() + 1, String(date.getUTCFullYear()));
  }

  return normalizedValue;
};

export default function WarehouseStaffPortal() {
  const { user } = useAppAuth();
  const [activeTab, setActiveTab] = useState<"balance" | "stock_entry" | "stock_in" | "stock_out" | "pdf_documents" | "transportation_rent">("balance");
  const [pdfDocuments, setPdfDocuments] = useState<PdfDocument[]>([]);
  const [pdfLayout, setPdfLayout] = useState<"table" | "grid" | "list">("table");
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(true);
  const [pdfTables, setPdfTables] = useState<Record<string, PdfTableData>>({});
  const [pdfParsingDocumentId, setPdfParsingDocumentId] = useState<string | null>(null);

  // Master Data
  const [partiesList, setPartiesList] = useState<Party[]>([]);
  const [productsList, setProductsList] = useState<Product[]>([]);
  
  // Inventory Data
  const [inOutLogs, setInOutLogs] = useState<InventoryLog[]>([]);
  const [stockBalances, setStockBalances] = useState<StockBalance[]>([]);
  const [productBomCapacities, setProductBomCapacities] = useState<ProductBomCapacity[]>([]);
  const [warehouseDataError, setWarehouseDataError] = useState<string | null>(null);

  // Tab 1: Balance Filters
  const [balPartyId, setBalPartyId] = useState("");
  const [balProductId, setBalProductId] = useState("");

  // Tab 2: Stock IN Filters & Date Range
  const [inPartyId, setInPartyId] = useState("");
  const [inProductId, setInProductId] = useState("");
  const [inStartDate, setInStartDate] = useState("");
  const [inEndDate, setInEndDate] = useState("");

  // Tab 3: Stock OUT Filters & Date Range
  const [outPartyId, setOutPartyId] = useState("");
  const [outProductId, setOutProductId] = useState("");
  const [outStartDate, setOutStartDate] = useState("");
  const [outEndDate, setOutEndDate] = useState("");

  const [movementAction, setMovementAction] = useState<"IN" | "OUT">("IN");
  const [movementPartyId, setMovementPartyId] = useState("");
  const [movementProductId, setMovementProductId] = useState("");
  const [movementComponentType, setMovementComponentType] = useState("");
  const [movementQuantity, setMovementQuantity] = useState("");
  const [movementRemarks, setMovementRemarks] = useState("");
  const [movementSubmitting, setMovementSubmitting] = useState(false);
  const [movementError, setMovementError] = useState<string | null>(null);
  const [movementSuccess, setMovementSuccess] = useState<string | null>(null);
  const [masterDataDraft, setMasterDataDraft] = useState<MasterDataDraft | null>(null);
  const [masterDataPartyId, setMasterDataPartyId] = useState("");
  const [masterDataProductId, setMasterDataProductId] = useState("");
  const [masterDataSaving, setMasterDataSaving] = useState(false);
  const [masterDataError, setMasterDataError] = useState<string | null>(null);
  const [masterDataSuccess, setMasterDataSuccess] = useState<string | null>(null);

  const actorName = user?.email?.trim() || "office@gmail.com";

  const fetchWarehouseData = useCallback(async () => {
    const { data: partyData, error: partyError } = await supabase.from("parties").select("*").order("name");
    if (partyError) throw new Error(`Parties: ${partyError.message} (${partyError.code})`);

    const { data: prodData, error: productsError } = await supabase.from("products").select("*").order("product_name");
    if (productsError) throw new Error(`Products: ${productsError.message} (${productsError.code})`);

    const { data: logData, error: logsError } = await supabase.from("inventory_logs").select("*").order("created_at", { ascending: false });
    if (logsError) throw new Error(`Inventory logs: ${logsError.message} (${logsError.code})`);

    const { data: stockData, error: stockError } = await supabase.from("inventory").select("*");
    if (stockError) throw new Error(`Inventory balances: ${stockError.message} (${stockError.code})`);

    const { data: bomData, error: bomError } = await supabase
        .from("product_bom")
        .select("product_id, component_type, ml_capacity, capacity_unit");
    if (bomError) throw new Error(`Product BOM: ${bomError.message} (${bomError.code})`);

    return {
      parties: partyData ?? [],
      products: prodData ?? [],
      logs: logData ?? [],
      stock: stockData ?? [],
      bom: bomData ?? [],
    };
  }, []);

  const refreshWarehouseData = useCallback(async () => {
    try {
      const { parties, products, logs, stock, bom } = await fetchWarehouseData();
      setPartiesList(parties);
      setProductsList(products);
      setInOutLogs(logs);
      setStockBalances(stock);
      setProductBomCapacities(bom);
      setWarehouseDataError(null);
    } catch (error) {
      setWarehouseDataError(error instanceof Error ? error.message : String(error));
    }
  }, [fetchWarehouseData]);

  useEffect(() => {
    let isMounted = true;
    void fetchWarehouseData()
      .then(({ parties, products, logs, stock, bom }) => {
        if (!isMounted) return;
        setPartiesList(parties);
        setProductsList(products);
        setInOutLogs(logs);
        setStockBalances(stock);
        setProductBomCapacities(bom);
        setWarehouseDataError(null);
      })
      .catch((error: unknown) => {
        if (isMounted) {
          setWarehouseDataError(error instanceof Error ? error.message : String(error));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [fetchWarehouseData]);

  useEffect(
    () => subscribeToProductChanges(() => void refreshWarehouseData()),
    [refreshWarehouseData]
  );

  useEffect(() => {
    const channel = supabase
      .channel(`parties-live-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "parties" }, () => {
        void refreshWarehouseData();
      })
      .subscribe((status, error) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error("Party change subscription issue:", status, error);
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [refreshWarehouseData]);

  const fetchPdfDocuments = useCallback(async () => {
    setPdfLoading(true);
    setPdfError(null);

    try {
      const { data, error } = await supabase
        .from("pdf_documents")
        .select("id, file_name, file_path, file_size, created_at")
        .order("created_at", { ascending: false });
      if (error) throw error;

      const rows = data ?? [];
      const documents = await Promise.all(rows.map(async (row) => {
        const { data: signedData, error: signedError } = await supabase.storage
          .from("pdf_documents")
          .createSignedUrl(row.file_path, 60 * 60);
        if (signedError) throw signedError;

        return {
          id: row.id,
          name: row.file_name,
          size: row.file_size,
          url: signedData.signedUrl,
          storagePath: row.file_path,
          uploadedAt: new Date(row.created_at).toLocaleString(),
        };
      }));

      setPdfDocuments(documents);
    } catch (error: unknown) {
      setPdfError(error instanceof Error ? error.message : String(error));
    } finally {
      setPdfLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void fetchPdfDocuments();
    });
  }, [fetchPdfDocuments]);

  const handlePdfUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setPdfError(null);
    const selectedFiles = Array.from(event.target.files ?? []);
    if (selectedFiles.length === 0) return;

    const rejectedNames: string[] = [];
    const parseErrors: string[] = [];
    setPdfUploading(true);

    try {
      for (const file of selectedFiles) {
        const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
        if (!isPdf) {
          rejectedNames.push(file.name);
          continue;
        }
        if (file.size > 25 * 1024 * 1024) {
          rejectedNames.push(`${file.name} (over 25 MB)`);
          continue;
        }

        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
        const storagePath = `${user?.id ?? "unknown"}/${crypto.randomUUID()}/${safeName}`;
        const { error: uploadError } = await supabase.storage
          .from("pdf_documents")
          .upload(storagePath, file, {
            contentType: "application/pdf",
            upsert: false,
          });
        if (uploadError) throw uploadError;

        const { data: metadata, error: metadataError } = await supabase
          .from("pdf_documents")
          .insert({
            file_name: file.name,
            file_path: storagePath,
            mime_type: "application/pdf",
            file_size: file.size,
            uploaded_by: user?.id,
          })
          .select("id")
          .single();
        if (metadataError) {
          await supabase.storage.from("pdf_documents").remove([storagePath]);
          throw metadataError;
        }

        if (metadata) {
          setPdfParsingDocumentId(metadata.id);
          try {
            const table = await parsePdfTable(await file.arrayBuffer());
            setPdfTables((current) => ({ ...current, [metadata.id]: table }));
          } catch (error: unknown) {
            parseErrors.push(
              `${file.name} uploaded, but its table could not be extracted: ${
                error instanceof Error ? error.message : String(error)
              }`
            );
          } finally {
            setPdfParsingDocumentId(null);
          }
        }
      }
      await fetchPdfDocuments();
    } catch (error: unknown) {
      setPdfError(error instanceof Error ? error.message : String(error));
    } finally {
      setPdfUploading(false);
      if (rejectedNames.length > 0 || parseErrors.length > 0) {
        setPdfError((current) => [
          current,
          rejectedNames.length > 0
            ? `Skipped invalid or oversized files: ${rejectedNames.join(", ")}`
            : "",
          ...parseErrors,
        ].filter(Boolean).join(" "));
      }
      event.target.value = "";
    }
  };

  const removePdfDocument = async (documentId: string) => {
    const documentToRemove = pdfDocuments.find((document) => document.id === documentId);
    if (!documentToRemove) return;

    setPdfError(null);
    const { error: storageError } = await supabase.storage
      .from("pdf_documents")
      .remove([documentToRemove.storagePath]);
    if (storageError) {
      setPdfError(storageError.message);
      return;
    }

    const { error: metadataError } = await supabase
      .from("pdf_documents")
      .delete()
      .eq("id", documentId);
    if (metadataError) {
      setPdfError(metadataError.message);
      return;
    }

    setPdfDocuments((current) => current.filter((document) => document.id !== documentId));
    setPdfTables((current) => {
      const tables = { ...current };
      delete tables[documentId];
      return tables;
    });
  };

  const clearPdfDocuments = async () => {
    setPdfError(null);
    const storagePaths = pdfDocuments.map((document) => document.storagePath);
    if (storagePaths.length === 0) return;

    const { error: storageError } = await supabase.storage
      .from("pdf_documents")
      .remove(storagePaths);
    if (storageError) {
      setPdfError(storageError.message);
      return;
    }

    const documentIds = pdfDocuments.map((document) => document.id);
    const { error: metadataError } = await supabase
      .from("pdf_documents")
      .delete()
      .in("id", documentIds);
    if (metadataError) {
      setPdfError(metadataError.message);
      return;
    }

    setPdfDocuments([]);
    setPdfTables({});
  };

  const formatPdfSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const parsePdfTable = async (fileData: ArrayBuffer): Promise<PdfTableData> => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(fileData.slice(0)) }).promise;
    const extractedRows: string[][] = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      let positionedItems = textContent.items.flatMap((item) => {
        if (!("str" in item) || !item.str.trim()) return [];
        return [{
          text: item.str.trim(),
          x: item.transform[4],
          y: item.transform[5],
          width: item.width,
        }];
      });

      if (positionedItems.map((item) => item.text).join("").replace(/\s/g, "").length < 30) {
        const viewport = page.getViewport({ scale: 2 });
        const canvas = window.document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d");
        if (context) {
          await page.render({ canvas, canvasContext: context, viewport }).promise;
          const { createWorker } = await import("tesseract.js");
          const worker = await createWorker(["eng", "urd"]);
          try {
            const result = await worker.recognize(canvas);
            const words = result.data.blocks?.flatMap((block) =>
              block.paragraphs.flatMap((paragraph) =>
                paragraph.lines.flatMap((line) => line.words)
              )
            ) ?? [];
            positionedItems = words
              .filter((word) => word.text.trim() && word.confidence >= 25)
              .map((word) => ({
                text: word.text.trim(),
                x: word.bbox.x0 / 2,
                y: -word.bbox.y0 / 2,
                width: (word.bbox.x1 - word.bbox.x0) / 2,
              }));
          } finally {
            await worker.terminate();
          }
        }
      }

      const lines: Array<{ y: number; items: typeof positionedItems }> = [];
      positionedItems
        .sort((first, second) => second.y - first.y || first.x - second.x)
        .forEach((item) => {
          let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 4);
          if (!line) {
            line = { y: item.y, items: [] };
            lines.push(line);
          }
          line.items.push(item);
        });

      lines.sort((first, second) => second.y - first.y).forEach((line) => {
        const cells: string[] = [];
        let currentCell = "";
        let previousRight = Number.NEGATIVE_INFINITY;

        line.items.sort((first, second) => first.x - second.x).forEach((item) => {
          const gap = item.x - previousRight;
          if (currentCell && gap > 18) {
            cells.push(currentCell.trim());
            currentCell = "";
          } else if (currentCell) {
            currentCell += " ";
          }
          currentCell += item.text;
          previousRight = item.x + item.width;
        });

        if (currentCell.trim()) cells.push(currentCell.trim());
        if (cells.some(Boolean)) extractedRows.push(cells);
      });
    }

    if (extractedRows.length === 0) {
      throw new Error("No readable text or table rows were found in this PDF.");
    }

    const headerSearchRows = extractedRows.slice(0, 20);
    const headerIndex = headerSearchRows.findIndex((row) =>
      row.some((cell) => /product|item|material/i.test(cell)) &&
      row.some((cell) => /warehouse|quantity|qty/i.test(cell))
    );
    const resolvedHeaderIndex = headerIndex >= 0
      ? headerIndex
      : headerSearchRows.reduce(
          (bestIndex, row, index, rows) =>
            row.length > (rows[bestIndex]?.length ?? 0) ? index : bestIndex,
          0
        );
    const headerIndexInAllRows = resolvedHeaderIndex;
    const headerCells = extractedRows[headerIndexInAllRows];
    if (!headerCells) {
      throw new Error("Could not find table headers in this PDF.");
    }
    const columnCount = Math.max(headerCells.length, ...extractedRows.map((row) => row.length));
    const columns = Array.from({ length: columnCount }, (_, index) => {
      const label = headerCells[index]?.trim() || `Column ${index + 1}`;
      const duplicateCount = headerCells.slice(0, index).filter((header) => header === label).length;
      return duplicateCount ? `${label} ${duplicateCount + 1}` : label;
    });
    const normalizedHeaders = headerCells.map((cell) => cell.toLowerCase().trim());
    const outputTitleIndex = extractedRows.findIndex((row) =>
      row.some((cell) => /outputs?\s*\(?production\)?/i.test(cell))
    );
    const outputHeaderIndex = extractedRows.findIndex((row, index) =>
      index > headerIndexInAllRows &&
      index > outputTitleIndex &&
      row.some((cell) => /product|item|material/i.test(cell)) &&
      row.some((cell) => /warehouse/i.test(cell)) &&
      row.some((cell) => /quantity|qty/i.test(cell))
    );
    const inputEndIndex = outputHeaderIndex >= 0
      ? outputHeaderIndex
      : extractedRows.length;
    const productColumnIndex = normalizedHeaders.findIndex((header) =>
      /product|item|material/i.test(header)
    );
    const resolvedProductColumnIndex = productColumnIndex >= 0 ? productColumnIndex : 0;
    const percentagePattern = /\(?\d+(?:[.,]\d+)?\s*%+\)?/gi;
    const standalonePercentagePattern = /^\(?\s*\d+(?:[.,]\d+)?\s*%+\s*\)?$/i;
    const mergedDataRows: string[][] = [];

    extractedRows.slice(headerIndexInAllRows + 1, inputEndIndex).forEach((cells) => {
      const standalonePercent = cells.length === 1
        ? cells[0].match(standalonePercentagePattern)?.[0]?.trim()
        : null;

      if (standalonePercent) {
        if (mergedDataRows.length > 0) {
          const previousRow = mergedDataRows[mergedDataRows.length - 1];
          const previousProductIndex = Math.min(
            resolvedProductColumnIndex,
            previousRow.length - 1
          );
          previousRow[previousProductIndex] =
            `${previousRow[previousProductIndex]}\n(${standalonePercent.replace(/[()]/g, "")}%)`
              .replace(/\n+/g, "\n")
              .trim();
        }
        return;
      }

      const percentageMatches = cells.flatMap((cell) => cell.match(percentagePattern) ?? []);
      if (percentageMatches.length > 0) {
        const cleanedRow = cells
          .map((cell) => cell.replace(percentagePattern, "").replace(/\s{2,}/g, " ").trim())
          .filter(Boolean);
        const originalProductCell = cells[resolvedProductColumnIndex]?.trim()
          ?? cleanedRow[0]
          ?? "";
        const cleanedProductCell = originalProductCell
          .replace(percentagePattern, "")
          .replace(/\s{2,}/g, " ")
          .trim();
        const percentageLines = Array.from(new Set(
          percentageMatches.map((match) => {
            const cleanMatch = match.trim();
            const value = cleanMatch.replace(/[()]/g, "").trim();
            return `(${value})`;
          })
        ));

        if (cleanedProductCell) {
          const cleanedProductIndex = cleanedRow.findIndex((cell) =>
            cell === cleanedProductCell ||
            cleanedProductCell.includes(cell) ||
            cell.includes(cleanedProductCell)
          );
          const targetIndex = cleanedProductIndex >= 0 ? cleanedProductIndex : 0;
          cleanedRow[targetIndex] =
            `${cleanedRow[targetIndex]}\n${percentageLines.join("\n")}`
              .replace(/\n+/g, "\n")
              .trim();
        } else if (cleanedRow.length > 0) {
          cleanedRow[0] = `${cleanedRow[0]}\n${percentageLines.join("\n")}`.trim();
        }
        if (cleanedRow.some(Boolean)) mergedDataRows.push(cleanedRow);
        return;
      }

      if (cells.some((cell) => cell.trim())) mergedDataRows.push([...cells]);
    });

    const rows = mergedDataRows.flatMap((cells) => {
      if (cells.every((cell) => !cell.trim())) return [];
      if (
        cells.length === normalizedHeaders.length &&
        cells.every((cell, index) => cell.toLowerCase().trim() === normalizedHeaders[index])
      ) {
        return [];
      }
      const values = Array.from({ length: columns.length }, (_, index) =>
        cells[index]?.trim() ?? ""
      );
      if (cells.length > columns.length) {
        values[columns.length - 1] = [values[columns.length - 1], ...cells.slice(columns.length)]
          .filter(Boolean)
          .join(" ");
      }
      return [
        Object.fromEntries(
          columns.map((column, index) => [
            column,
            isManufacturingOrExpiryColumn(column) ? formatMonthYear(values[index]) : values[index],
          ])
        ),
      ];
    });

    let outputColumns: string[] = [];
    let outputRows: Record<string, string>[] = [];
    if (outputHeaderIndex >= 0) {
      const outputHeaderCells = extractedRows[outputHeaderIndex];
      const outputColumnCount = Math.max(
        outputHeaderCells.length,
        ...extractedRows.slice(outputHeaderIndex + 1).map((row) => row.length)
      );
      outputColumns = Array.from({ length: outputColumnCount }, (_, index) => {
        const label = outputHeaderCells[index]?.trim() || `Column ${index + 1}`;
        const duplicateCount = outputHeaderCells
          .slice(0, index)
          .filter((header) => header === label).length;
        return duplicateCount ? `${label} ${duplicateCount + 1}` : label;
      });
      outputRows = extractedRows
        .slice(outputHeaderIndex + 1)
        .filter((cells) =>
          cells.some((cell) => cell.trim()) &&
          !cells.every((cell, index) =>
            cell.toLowerCase().trim() === outputHeaderCells[index]?.toLowerCase().trim()
          )
        )
        .map((cells) => {
          const values = Array.from({ length: outputColumns.length }, (_, index) =>
            cells[index]?.trim() ?? ""
          );
          if (cells.length > outputColumns.length) {
            values[outputColumns.length - 1] = [
              values[outputColumns.length - 1],
              ...cells.slice(outputColumns.length),
            ].filter(Boolean).join(" ");
          }
          return Object.fromEntries(
            outputColumns.map((column, index) => [
              column,
              isManufacturingOrExpiryColumn(column) ? formatMonthYear(values[index]) : values[index],
            ])
          );
        });
    }

    const reportFieldLabels = [
      "Assembly Product",
      "Warehouse",
      "Quantity To Produce",
      "Nigehban Group",
      "Number",
      "Date",
      "Due Date",
      "Reference",
      "DEPARTMENT",
    ];
    const reportDetails: Record<string, string> = {};
    extractedRows.forEach((cells) => {
      cells.forEach((cell, index) => {
        const label = reportFieldLabels.find((candidate) => {
          const normalizedCell = cell.toLowerCase().trim();
          const normalizedLabel = candidate.toLowerCase();
          return normalizedCell === normalizedLabel ||
            normalizedCell.startsWith(`${normalizedLabel}:`) ||
            normalizedCell.startsWith(`${normalizedLabel} :`) ||
            normalizedCell.startsWith(`${normalizedLabel} `);
        });
        if (!label || reportDetails[label]) return;

        const inlineValue = cell
          .slice(label.length)
          .replace(/^\s*:?\s*/, "")
          .trim();
        const nextCell = cells[index + 1]?.trim() ?? "";
        const nextCellIsLabel = reportFieldLabels.some((candidate) => {
          const normalizedNext = nextCell.toLowerCase();
          const normalizedLabel = candidate.toLowerCase();
          return normalizedNext === `${normalizedLabel}:` ||
            normalizedNext === normalizedLabel ||
            normalizedNext.startsWith(`${normalizedLabel}:`);
        });
        const value = inlineValue || (nextCellIsLabel ? "" : nextCell);
        if (value) {
          reportDetails[label] = value;
        }
      });
    });

    const extractedText = extractedRows.flat().join(" ");
    const reportTitle = /material\s+issuance\s+list/i.test(extractedText)
      ? "Material Issuance List"
      : null;
    const brandName = /nigehban/i.test(extractedText) ? "Nigehban" : null;

    return {
      columns,
      rows,
      outputColumns,
      outputRows,
      filters: {},
      reportTitle,
      brandName,
      reportDetails,
    };
  };

  const convertPdfToTable = async (pdfDocument: PdfDocument) => {
    setPdfError(null);
    setPdfParsingDocumentId(pdfDocument.id);
    try {
      const response = await fetch(pdfDocument.url);
      if (!response.ok) throw new Error(`Could not read PDF (${response.status})`);
      const table = await parsePdfTable(await response.arrayBuffer());
      setPdfTables((current) => ({ ...current, [pdfDocument.id]: table }));
    } catch (error: unknown) {
      setPdfError(error instanceof Error ? error.message : String(error));
    } finally {
      setPdfParsingDocumentId(null);
    }
  };

  const getFilteredPdfRows = (table: PdfTableData) =>
    table.rows.filter((row) =>
      table.columns.every((column) =>
        (row[column] ?? "").toLowerCase().includes((table.filters[column] ?? "").toLowerCase().trim())
      )
    );

  const updatePdfCell = (
    documentId: string,
    rowIndex: number,
    column: string,
    value: string
  ) => {
    setPdfTables((current) => {
      const table = current[documentId];
      if (!table) return current;
      const cellValue = isManufacturingOrExpiryColumn(column) ? formatMonthYear(value) : value;
      const rows = table.rows.map((row, index) =>
        index === rowIndex ? { ...row, [column]: cellValue } : row
      );
      return { ...current, [documentId]: { ...table, rows } };
    });
  };

  const updatePdfFilter = (documentId: string, column: string, value: string) => {
    setPdfTables((current) => {
      const table = current[documentId];
      if (!table) return current;
      return {
        ...current,
        [documentId]: {
          ...table,
          filters: { ...table.filters, [column]: value },
        },
      };
    });
  };

  const closePdfTable = (documentId: string) => {
    setPdfTables((current) => {
      if (!current[documentId]) return current;
      const remainingTables = { ...current };
      delete remainingTables[documentId];
      return remainingTables;
    });
  };

  const downloadFilteredPdf = (pdfDocument: PdfDocument, table: PdfTableData) => {
    const filteredRows = getFilteredPdfRows(table);
    if (filteredRows.length === 0) {
      setPdfError("No rows match the current filters, so there is nothing to download.");
      return;
    }

    setPdfError(null);
    const pdf = new jsPDF({ orientation: "portrait", format: "a4" });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const margin = 14;
    const warehouseColumn = table.columns.find((column) => column.toLowerCase().includes("warehouse"));
    const filteredWarehouses = warehouseColumn
      ? Array.from(new Set(
          filteredRows
            .map((row) => row[warehouseColumn]?.trim())
            .filter((warehouse): warehouse is string => Boolean(warehouse))
        ))
      : [];
    const warehouseFilter = warehouseColumn
      ? table.filters[warehouseColumn]?.trim() ?? ""
      : "";
    const warehouseValue = warehouseFilter
      ? filteredWarehouses.join(", ") || warehouseFilter
      : filteredWarehouses.join(", ") || table.reportDetails.Warehouse || "All Warehouses";
    const details: Record<string, string> = {
      ...table.reportDetails,
      Warehouse: warehouseValue,
    };
    const leftFields = [
      ["Assembly Product", details["Assembly Product"]],
      ["Warehouse", details.Warehouse],
      ["Quantity To Produce", details["Quantity To Produce"]],
      ["Nigehban Group", details["Nigehban Group"]],
    ].filter((field): field is [string, string] => Boolean(field[1]));
    const rightFields = [
      ["Number", details.Number],
      ["Date", details.Date],
      ["Due Date", details["Due Date"]],
      ["Reference", details.Reference],
      ["DEPARTMENT", details.DEPARTMENT],
    ].filter((field): field is [string, string] => Boolean(field[1]));

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(18);
    pdf.text(table.brandName ?? "Nigehban", margin, 21);
    pdf.text(table.reportTitle ?? "Material Issuance List", pageWidth - margin, 21, { align: "right" });
    pdf.setLineWidth(0.7);
    pdf.line(margin, 28, pageWidth - margin, 28);

    const detailY = 40;
    const detailRowHeight = 6;
    const drawFields = (fields: [string, string][], labelX: number, valueX: number) => {
      fields.forEach(([label, value], index) => {
        const y = detailY + index * detailRowHeight;
        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(10);
        pdf.text(`${label}:`, labelX, y);
        pdf.setFont("helvetica", "normal");
        pdf.text(value, valueX, y, { maxWidth: pageWidth - valueX - margin });
      });
    };
    drawFields(leftFields, margin + 2, 64);
    drawFields(rightFields, pageWidth / 2 + 2, pageWidth / 2 + 42);

    const inputsHeadingY =
      detailY + Math.max(leftFields.length, rightFields.length, 1) * detailRowHeight + 10;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(12);
    pdf.text("Inputs (Consumption)", margin, inputsHeadingY);
    autoTable(pdf, {
      startY: inputsHeadingY + 6,
      margin: { left: margin, right: margin },
      head: [table.columns],
      body: filteredRows.map((row) => table.columns.map((column) => row[column] ?? "")),
      theme: "plain",
      styles: { fontSize: 9, cellPadding: 2, textColor: [25, 25, 25], lineColor: [180, 180, 180], valign: "middle" },
      headStyles: {
        fillColor: [255, 255, 255],
        textColor: [0, 0, 0],
        fontStyle: "bold",
        lineColor: [0, 0, 0],
        lineWidth: 0.5,
      },
    });
    const inputQuantityColumn = table.columns.find((column) =>
      /^(quantity|qty)$/i.test(column.trim()) ||
      /quantity|qty/i.test(column)
    );
    const inputQuantityTotal = getPdfQuantityTotal(filteredRows, inputQuantityColumn);
    let currentTableEndY =
      (pdf as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY
      ?? inputsHeadingY + 30;
    if (inputQuantityTotal) {
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(10);
      pdf.text(`Total Input Quantity: ${inputQuantityTotal}`, pageWidth - margin, currentTableEndY + 10, {
        align: "right",
      });
      currentTableEndY += 12;
    }
    if (table.outputColumns.length > 0 && table.outputRows.length > 0) {
      const outputsHeadingY = currentTableEndY + 10;
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(12);
      pdf.text("Outputs (Production)", margin, outputsHeadingY);
      autoTable(pdf, {
        startY: outputsHeadingY + 6,
        margin: { left: margin, right: margin },
        head: [table.outputColumns],
        body: table.outputRows.map((row) =>
          table.outputColumns.map((column) => row[column] ?? "")
        ),
        theme: "plain",
        styles: { fontSize: 9, cellPadding: 2, textColor: [25, 25, 25], lineColor: [180, 180, 180], valign: "middle" },
        headStyles: {
          fillColor: [255, 255, 255],
          textColor: [0, 0, 0],
          fontStyle: "bold",
          lineColor: [0, 0, 0],
          lineWidth: 0.5,
        },
      });
      const outputQuantityColumn = table.outputColumns.find((column) =>
        /^(quantity|qty)$/i.test(column.trim()) ||
        /quantity|qty/i.test(column)
      );
      const outputQuantityTotal = getPdfQuantityTotal(table.outputRows, outputQuantityColumn);
      if (outputQuantityTotal) {
        const outputTableEndY =
          (pdf as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY
          ?? outputsHeadingY + 30;
        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(10);
        pdf.text(`Total Output Quantity: ${outputQuantityTotal}`, pageWidth - margin, outputTableEndY + 10, {
          align: "right",
        });
        currentTableEndY = outputTableEndY + 12;
      } else {
        currentTableEndY =
          (pdf as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY
          ?? outputsHeadingY + 30;
      }
    }
    const warehouseNames = warehouseValue.split(",").map((name) => name.trim()).filter(Boolean);
    const isNfPackagingWarehouse =
      warehouseNames.length === 1 &&
      /\bnf\b/i.test(warehouseNames[0]) &&
      /packaging/i.test(warehouseNames[0]);
    if (isNfPackagingWarehouse) {
      const signatureY = currentTableEndY + 10;
      const pageHeight = pdf.internal.pageSize.getHeight();
      const needsNewPage = signatureY + 42 > pageHeight - margin;
      if (needsNewPage) {
        pdf.addPage();
      }
      const sectionY = needsNewPage ? margin : signatureY;

      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(11);
      pdf.text("Material Return (if applicable)", margin, sectionY);
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      const returnQtyY = sectionY + 13;
      pdf.text("Return Qty:", margin, returnQtyY);
      pdf.line(margin + 24, returnQtyY + 1, pageWidth / 2 - 10, returnQtyY + 1);
      pdf.text("Good Qty:", pageWidth / 2 + 4, returnQtyY);
      pdf.line(pageWidth / 2 + 25, returnQtyY + 1, pageWidth - margin, returnQtyY + 1);

      const signatureLineY = sectionY + 30;
      const signatureColumnWidth = (pageWidth - margin * 2) / 3;
      const signatureLabels = ["Material Issued By", "Material Received By", "Paper Received Sign"];
      signatureLabels.forEach((label, index) => {
        const x = margin + index * signatureColumnWidth;
        pdf.line(x + 2, signatureLineY, x + signatureColumnWidth - 8, signatureLineY);
        pdf.text(label, x + 2, signatureLineY + 6);
      });
    }
    pdf.save(`${pdfDocument.name.replace(/\.pdf$/i, "")}_filtered.pdf`);
  };

  const downloadPdfJson = () => {
    const jsonData = pdfDocuments.map((document) => ({
      id: document.id,
      file_name: document.name,
      file_path: document.storagePath,
      mime_type: "application/pdf",
      file_size: document.size,
      uploaded_at: document.uploadedAt,
    }));
    const blob = new Blob([JSON.stringify(jsonData, null, 2)], {
      type: "application/json",
    });
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = `pdf_documents_${new Date().toISOString().split("T")[0]}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);
  };

  const getProductId = (partyName?: string, productName?: string) => {
    if (!partyName || !productName) return undefined;
    const party = partiesList.find((item) => item.name.toLowerCase() === partyName.toLowerCase());
    return productsList.find((item) =>
      item.product_name.toLowerCase() === productName.toLowerCase() &&
      (!party || item.party_id === party.id)
    )?.id;
  };
  const filteredProductsForBal = productsList.filter((p) => p.party_id === balPartyId);
  const filteredProductsForIn = productsList.filter((p) => p.party_id === inPartyId);
  const filteredProductsForOut = productsList.filter((p) => p.party_id === outPartyId);
  const filteredProductsForMovement = productsList.filter((p) => p.party_id === movementPartyId);
  const movementComponentTypes = Array.from(new Set(
    productBomCapacities
      .filter((bom) => bom.product_id === movementProductId)
      .map((bom) => bom.component_type.trim())
      .filter(Boolean)
  ));
  const formatStockInComponent = (log: InventoryLog) => {
    const componentType = log.component_type.trim().toLowerCase();
    if (!["bottle", "tube", "jar"].includes(componentType)) return log.component_type.toUpperCase();

    const matchingBom = productBomCapacities.find(
      (bom) => {
        if (bom.component_type.trim().toLowerCase() !== componentType) return false;
        return bom.product_id === getProductId(log.party_name, log.product_name);
      }
    );
    if (!matchingBom?.ml_capacity || (matchingBom.capacity_unit || "ML") !== "ML") {
      return log.component_type.toUpperCase();
    }

    return `${log.component_type.toUpperCase()} (${matchingBom.ml_capacity} ML)`;
  };

  // Export Utilities
  const exportExcel = (data: ExportRow[], fileName: string) => {
    const exportData = data.map((row) =>
      typeof row.component_type === "string"
        ? { ...row, component_type: row.component_type.toUpperCase() }
        : row
    );
    const partyKey = Object.keys(exportData[0] ?? {}).find((key) =>
      ["party", "party name", "party_name"].includes(key.toLowerCase().replace(/_/g, " ").trim())
    );
    const partyNames = Array.from(new Set(
      exportData.map((row) => String(partyKey ? row[partyKey] ?? "" : "").trim()).filter(Boolean)
    ));
    const partyHeading = partyNames.length === 1 ? partyNames[0] : partyNames.length > 1 ? "Multiple Parties" : "All Parties";
    const worksheet = XLSX.utils.aoa_to_sheet([[partyHeading], [fileName]]);
    XLSX.utils.sheet_add_json(worksheet, exportData, { origin: "A4" });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Report");
    XLSX.writeFile(workbook, `${fileName}_${new Date().toISOString().split("T")[0]}.xlsx`);
  };

  const exportPDF = (title: string, headers: string[], body: ExportCell[][]) => {
    const doc = new jsPDF({ orientation: "portrait", format: "a4" });
    const partyColumn = headers.findIndex((header) =>
      ["party", "party name"].includes(header.toLowerCase().trim())
    );
    const partyNames = partyColumn < 0 ? [] : Array.from(new Set(
      body.map((row) => String(row[partyColumn] ?? "").trim()).filter(Boolean)
    ));
    const partyHeading = partyNames.length === 1 ? partyNames[0] : partyNames.length > 1 ? "Multiple Parties" : "All Parties";
    const pageWidth = doc.internal.pageSize.getWidth();
    doc.setFontSize(14);
    doc.setFont("helvetica", "bold");
    doc.text(partyHeading, 14, 16);
    doc.setFontSize(12);
    doc.text(title.toUpperCase(), 14, 24);
    doc.setLineWidth(0.5);
    doc.line(14, 29, pageWidth - 14, 29);

    autoTable(doc, {
      startY: 34,
      head: [headers],
      body: body,
      theme: "grid",
      headStyles: { fillColor: [37, 99, 235] },
      styles: { fontSize: 8 },
    });

    doc.save(`${title.toLowerCase().replace(/\s+/g, "_")}_${new Date().toISOString().split("T")[0]}.pdf`);
  };

  // Filtered lists
  const stockBalancesWithBomComponents = [...stockBalances];
  const bomBalanceKeys = new Set<string>();
  for (const bom of productBomCapacities) {
    const product = productsList.find((item) => item.id === bom.product_id);
    const componentType = bom.component_type.trim();
    if (!product || !componentType) continue;

    const balanceKey = `${product.id}:${componentType.toLowerCase()}`;
    if (bomBalanceKeys.has(balanceKey)) continue;
    bomBalanceKeys.add(balanceKey);

    const partyName = partiesList.find((party) => party.id === product.party_id)?.name ?? "General";
    const hasStockRow = stockBalances.some((stock) =>
      (stock.product_id === product.id ||
        (!stock.product_id && stock.product_name?.toLowerCase() === product.product_name.toLowerCase())) &&
      (stock.party_id === product.party_id ||
        (!stock.party_id && stock.party_name.toLowerCase() === partyName.toLowerCase())) &&
      stock.component_type.trim().toLowerCase() === componentType.toLowerCase()
    );
    if (hasStockRow) continue;

    stockBalancesWithBomComponents.push({
      id: `bom-zero-${balanceKey}`,
      party_id: product.party_id,
      party_name: partyName,
      product_id: product.id,
      product_name: product.product_name,
      component_type: componentType,
      quantity: 0,
    });
  }

  const filteredStockBalances = stockBalancesWithBomComponents
    .filter((s) => {
      if (balPartyId && s.party_id !== balPartyId) return false;
      if (balProductId && s.product_id !== balProductId) return false;
      return true;
    })
    .sort((first, second) =>
      (first.party_name || "General").localeCompare(second.party_name || "General", undefined, { sensitivity: "base" }) ||
      (first.product_name || "General").localeCompare(second.product_name || "General", undefined, { sensitivity: "base" })
    );
  const getStockBalanceCapacity = (stock: StockBalance) => {
    const componentType = stock.component_type.trim().toLowerCase();
    const matchingBom = productBomCapacities.find((bom) => {
      return bom.component_type.trim().toLowerCase() === componentType &&
        bom.product_id === getProductId(stock.party_name, stock.product_name);
    });
    return matchingBom?.ml_capacity == null
      ? "—"
      : `${matchingBom.ml_capacity} ${matchingBom.capacity_unit || "ML"}`;
  };
  const getStockBalanceRemarks = (stock: StockBalance) => {
    const matchingLog = inOutLogs.find((log) => {
      if (log.action_type !== "IN") return false;
      if (
        (log.party_name || "General").trim().toLowerCase() !== (stock.party_name || "General").trim().toLowerCase() ||
        (log.product_name || "General").trim().toLowerCase() !== (stock.product_name || "General").trim().toLowerCase() ||
        log.component_type.trim().toLowerCase() !== stock.component_type.trim().toLowerCase()
      ) {
        return false;
      }

      if (stock.component_type.trim().toLowerCase() !== "master_carton") return true;
      return (log.carton_count ?? null) === (stock.carton_count ?? null) &&
        (log.carton_name ?? null) === (stock.carton_name ?? null);
    });
    return matchingLog?.remarks?.trim() || "—";
  };
  const getStockBalanceExportRows = () =>
    filteredStockBalances.map((stock) => ({
      "Party Name": stock.party_name || "General",
      "Product Name": stock.product_name || "General",
      "Component Type": stock.component_type.toUpperCase(),
      "ML / GM": getStockBalanceCapacity(stock),
      "Qty": stock.quantity,
      "Remarks": getStockBalanceRemarks(stock),
    }));
  const getStockLogExportRows = (logs: InventoryLog[]) =>
    logs.map((log) => ({
      "Party Name": log.party_name,
      "Product Name": log.product_name || "N/A",
      "Component": formatStockInComponent(log),
      "Quantity": `${log.quantity} Pcs`,
      "Remarks": log.remarks,
      "Timestamp": new Date(log.created_at).toLocaleString(),
    }));

  const filteredStockInLogs = inOutLogs.filter((l) => {
    if (l.action_type !== "IN") return false;
    const matchedParty = partiesList.find((p) => p.name.toLowerCase() === l.party_name?.toLowerCase());
    const matchedProd = productsList.find((p) => p.product_name?.toLowerCase() === l.product_name?.toLowerCase());
    if (inPartyId && matchedParty?.id !== inPartyId) return false;
    if (inProductId && matchedProd?.id !== inProductId) return false;
    if (l.created_at) {
      const itemDate = new Date(l.created_at).toISOString().split("T")[0];
      if (inStartDate && itemDate < inStartDate) return false;
      if (inEndDate && itemDate > inEndDate) return false;
    }
    return true;
  });

  const filteredStockOutLogs = inOutLogs.filter((l) => {
    if (l.action_type !== "OUT") return false;
    const matchedParty = partiesList.find((p) => p.name.toLowerCase() === l.party_name?.toLowerCase());
    const matchedProd = productsList.find((p) => p.product_name?.toLowerCase() === l.product_name?.toLowerCase());
    if (outPartyId && matchedParty?.id !== outPartyId) return false;
    if (outProductId && matchedProd?.id !== outProductId) return false;
    if (l.created_at) {
      const itemDate = new Date(l.created_at).toISOString().split("T")[0];
      if (outStartDate && itemDate < outStartDate) return false;
      if (outEndDate && itemDate > outEndDate) return false;
    }
    return true;
  });

  const openMasterDataEditor = (draft: MasterDataDraft) => {
    setMasterDataError(null);
    setMasterDataSuccess(null);
    setMasterDataDraft(draft);
  };

  const handleSaveMasterData = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!masterDataDraft || masterDataSaving) return;

    const name = masterDataDraft.name.trim();
    if (!name) {
      setMasterDataError(`Enter a ${masterDataDraft.kind} name.`);
      return;
    }
    if (
      masterDataDraft.kind === "product" &&
      !partiesList.some((party) => party.id === masterDataDraft.partyId)
    ) {
      setMasterDataError("Select a valid party for this product.");
      return;
    }

    setMasterDataSaving(true);
    setMasterDataError(null);
    setMasterDataSuccess(null);
    try {
      if (masterDataDraft.kind === "party") {
        const code = masterDataDraft.code.trim().toUpperCase() || `CODE-${Date.now()}`;
        const result = masterDataDraft.id
          ? await supabase
              .from("parties")
              .update({ name, code })
              .eq("id", masterDataDraft.id)
              .select("id, name, code")
              .single()
          : await supabase
              .from("parties")
              .insert({ name, code })
              .select("id, name, code")
              .single();
        if (result.error) throw result.error;

        setPartiesList((current) =>
          [...current.filter((party) => party.id !== result.data.id), result.data].sort((a, b) =>
            a.name.localeCompare(b.name)
          )
        );
        setMasterDataSuccess(`Party "${result.data.name}" saved for all users.`);
      } else {
        const result = masterDataDraft.id
          ? await supabase
              .from("products")
              .update({ product_name: name, party_id: masterDataDraft.partyId })
              .eq("id", masterDataDraft.id)
              .select("id, product_name, party_id")
              .single()
          : await supabase
              .from("products")
              .insert({ product_name: name, party_id: masterDataDraft.partyId })
              .select("id, product_name, party_id")
              .single();
        if (result.error) throw result.error;

        setProductsList((current) =>
          [...current.filter((product) => product.id !== result.data.id), result.data].sort((a, b) =>
            a.product_name.localeCompare(b.product_name)
          )
        );
        setMovementProductId("");
        setMovementComponentType("");
        setBalProductId("");
        setInProductId("");
        setOutProductId("");
        setMasterDataSuccess(`Product "${result.data.product_name}" saved for all users.`);
      }

      setMasterDataDraft(null);
      await refreshWarehouseData();
    } catch (error: unknown) {
      setMasterDataError(
        error instanceof Error
          ? error.message
          : error && typeof error === "object" && "message" in error
            ? String(error.message)
            : String(error)
      );
    } finally {
      setMasterDataSaving(false);
    }
  };

  const handleInventoryMovement = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMovementError(null);
    setMovementSuccess(null);

    const quantity = Number(movementQuantity);
    const selectedParty = partiesList.find((party) => party.id === movementPartyId);
    const selectedProduct = productsList.find((product) => product.id === movementProductId);
    const componentType = movementComponentType.trim();

    if (!selectedParty || !selectedProduct || selectedProduct.party_id !== selectedParty.id) {
      setMovementError("Please select a valid party and product.");
      return;
    }
    if (!movementComponentTypes.some((type) => type.toLowerCase() === componentType.toLowerCase())) {
      setMovementError("Please select a component type assigned to this product.");
      return;
    }
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2_147_483_647) {
      setMovementError("Please enter a whole-number quantity between 1 and 2,147,483,647.");
      return;
    }
    if (!actorName) {
      setMovementError("Your account name could not be identified. Please sign in again.");
      return;
    }

    setMovementSubmitting(true);
    try {
      const { error } = await supabase.rpc("record_inventory_movement", {
        p_action_type: movementAction,
        p_party_id: selectedParty.id,
        p_product_id: selectedProduct.id,
        p_component_type: componentType,
        p_quantity: quantity,
        p_remarks: movementRemarks.trim() || null,
      });
      if (error) throw error;

      setMovementSuccess(`Stock ${movementAction} saved successfully. Recorded by ${actorName}.`);
      setMovementQuantity("");
      setMovementRemarks("");
      await refreshWarehouseData();
    } catch (error: unknown) {
      setMovementError(
        error instanceof Error
          ? error.message
          : error && typeof error === "object" && "message" in error
            ? String(error.message)
            : String(error)
      );
    } finally {
      setMovementSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0b0f19] text-slate-100 p-3 sm:p-6 font-sans space-y-6 uppercase">
      <div className="border-b border-slate-800 pb-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 max-w-7xl mx-auto">
        <div>
          <span className="text-[10px] sm:text-xs font-semibold text-emerald-400 uppercase tracking-wider">
            WAREHOUSE STAFF INVENTORY PORTAL
          </span>
          <h1 className="text-xl sm:text-2xl font-extrabold text-white mt-1">Stock Balance, IN & OUT Viewer</h1>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <Link href="/production-sheet" className="w-full rounded-xl border border-cyan-700 bg-cyan-800 px-3 py-2 text-center text-xs font-bold text-white hover:bg-cyan-700 sm:w-auto">
            Hourly Production Sheet
          </Link>
          <button
            onClick={refreshWarehouseData}
            className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-center text-xs font-bold text-slate-200 hover:bg-slate-700 sm:w-auto"
          >
            🔄 Refresh Data
          </button>
        </div>
      </div>

      <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6">
        {warehouseDataError && (
          <p role="alert" className="rounded-lg border border-rose-700/50 bg-rose-950/40 p-3 text-sm text-rose-300 normal-case">
            Inventory data could not be loaded: {warehouseDataError}
          </p>
        )}
        {/* Navigation Tabs */}
        <div className="flex gap-2 border-b border-slate-800 pb-3 overflow-x-auto scrollbar-thin">
          <button
            onClick={() => setActiveTab("balance")}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap shrink-0 ${
              activeTab === "balance" ? "bg-emerald-600 text-white shadow-lg" : "bg-[#121827] text-slate-400 hover:text-white"
            }`}
          >
            🏢 Inventory Balance
          </button>
          <button
            onClick={() => setActiveTab("stock_entry")}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap shrink-0 ${
              activeTab === "stock_entry" ? "bg-emerald-600 text-white shadow-lg" : "bg-[#121827] text-slate-400 hover:text-white"
            }`}
          >
            ➕ Stock IN / OUT
          </button>
          <button
            onClick={() => setActiveTab("stock_in")}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap shrink-0 ${
              activeTab === "stock_in" ? "bg-emerald-600 text-white shadow-lg" : "bg-[#121827] text-slate-400 hover:text-white"
            }`}
          >
            📥 Stock IN History
          </button>
          <button
            onClick={() => setActiveTab("stock_out")}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap shrink-0 ${
              activeTab === "stock_out" ? "bg-emerald-600 text-white shadow-lg" : "bg-[#121827] text-slate-400 hover:text-white"
            }`}
          >
            📤 Stock OUT History
          </button>
          <button
            onClick={() => setActiveTab("pdf_documents")}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap shrink-0 ${
              activeTab === "pdf_documents" ? "bg-emerald-600 text-white shadow-lg" : "bg-[#121827] text-slate-400 hover:text-white"
            }`}
          >
            📄 PDF Documents
          </button>
          <button
            onClick={() => setActiveTab("transportation_rent")}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap shrink-0 ${
              activeTab === "transportation_rent" ? "bg-emerald-600 text-white shadow-lg" : "bg-[#121827] text-slate-400 hover:text-white"
            }`}
          >
            🚚 Transportation Rent
          </button>
        </div>

        {activeTab === "stock_entry" && (
          <div className="bg-[#121827] border border-slate-800 p-4 sm:p-6 rounded-2xl shadow-xl space-y-4">
            <div>
              <h2 className="text-sm sm:text-md font-bold text-white">Record Inventory IN / OUT</h2>
              <p className="mt-1 text-xs text-slate-400">
                Every movement is automatically recorded with your account name in its remarks.
              </p>
            </div>

            <section className="space-y-3 rounded-xl border border-slate-700 bg-[#0b0f19] p-4">
             <div className="flex flex-wrap items-start justify-between gap-3">
               <div>
                 <h3 className="text-xs font-bold text-white">Manage shared parties and products</h3>
                 <p className="mt-1 text-[10px] text-slate-400">
                   Changes are saved for everyone using this inventory.
                 </p>
               </div>
               <div className="flex flex-wrap gap-2">
                 <button
                   type="button"
                   onClick={() => openMasterDataEditor({ kind: "party", name: "", code: "" })}
                   className="rounded-lg bg-emerald-700 px-3 py-2 text-[10px] font-bold text-white hover:bg-emerald-600"
                 >
                   Add party
                 </button>
                 <button
                   type="button"
                   disabled={partiesList.length === 0}
                   onClick={() =>
                     openMasterDataEditor({
                       kind: "product",
                       name: "",
                       partyId: partiesList[0]?.id ?? "",
                     })
                   }
                   className="rounded-lg bg-cyan-700 px-3 py-2 text-[10px] font-bold text-white hover:bg-cyan-600 disabled:cursor-not-allowed disabled:opacity-50"
                 >
                   Add product
                 </button>
               </div>
             </div>
             <div className="grid gap-3 sm:grid-cols-2">
               <div className="flex gap-2">
                 <select
                   aria-label="Select party to edit"
                   value={masterDataPartyId}
                   onChange={(event) => setMasterDataPartyId(event.target.value)}
                   className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#121827] p-2 text-xs text-white"
                 >
                   <option value="">Select party to edit</option>
                   {partiesList.map((party) => (
                     <option key={party.id} value={party.id}>{party.name}</option>
                   ))}
                 </select>
                 <button
                   type="button"
                   disabled={!masterDataPartyId}
                   onClick={() => {
                     const party = partiesList.find((item) => item.id === masterDataPartyId);
                     if (party) {
                       openMasterDataEditor({
                         kind: "party",
                         id: party.id,
                         name: party.name,
                         code: party.code ?? "",
                       });
                     }
                   }}
                   className="rounded-lg border border-slate-600 px-3 py-2 text-[10px] font-bold text-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
                 >
                   Edit party
                 </button>
               </div>
               <div className="flex gap-2">
                 <select
                   aria-label="Select product to edit"
                   value={masterDataProductId}
                   onChange={(event) => setMasterDataProductId(event.target.value)}
                   className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#121827] p-2 text-xs text-white"
                 >
                   <option value="">Select product to edit</option>
                   {productsList.map((product) => {
                     const partyName = partiesList.find((party) => party.id === product.party_id)?.name;
                     return (
                       <option key={product.id} value={product.id}>
                         {partyName ? `${partyName} · ` : ""}{product.product_name}
                       </option>
                     );
                   })}
                 </select>
                 <button
                   type="button"
                   disabled={!masterDataProductId}
                   onClick={() => {
                     const product = productsList.find((item) => item.id === masterDataProductId);
                     if (product) {
                       openMasterDataEditor({
                         kind: "product",
                         id: product.id,
                         name: product.product_name,
                         partyId: product.party_id,
                       });
                     }
                   }}
                   className="rounded-lg border border-slate-600 px-3 py-2 text-[10px] font-bold text-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
                 >
                   Edit product
                 </button>
               </div>
             </div>
             {masterDataSuccess && (
               <p role="status" className="text-xs text-emerald-300">{masterDataSuccess}</p>
             )}
            </section>

            {movementError && (
              <p role="alert" className="rounded-lg border border-rose-700/50 bg-rose-950/40 p-3 text-sm text-rose-300 normal-case">
                {movementError}
              </p>
            )}
            {movementSuccess && (
              <p role="status" className="rounded-lg border border-emerald-700/50 bg-emerald-950/40 p-3 text-sm text-emerald-300 normal-case">
                {movementSuccess}
              </p>
            )}

            <form onSubmit={handleInventoryMovement} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="movement-action" className="text-[10px] text-slate-400 block mb-1">Movement</label>
                  <select
                    id="movement-action"
                    value={movementAction}
                    onChange={(event) => setMovementAction(event.target.value === "OUT" ? "OUT" : "IN")}
                    className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                  >
                    <option value="IN">Stock IN</option>
                    <option value="OUT">Stock OUT</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="movement-party" className="text-[10px] text-slate-400 block mb-1">Party</label>
                  <select
                    id="movement-party"
                    required
                    value={movementPartyId}
                    onChange={(event) => {
                      setMovementPartyId(event.target.value);
                      setMovementProductId("");
                    }}
                    className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                  >
                    <option value="">-- Select Party --</option>
                    {partiesList.map((party) => (
                      <option key={party.id} value={party.id}>{party.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="movement-product" className="text-[10px] text-slate-400 block mb-1">Product</label>
                  <select
                    id="movement-product"
                    required
                    value={movementProductId}
                    onChange={(event) => {
                      setMovementProductId(event.target.value);
                      setMovementComponentType("");
                    }}
                    disabled={!movementPartyId}
                    className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white disabled:opacity-50"
                  >
                    <option value="">-- Select Product --</option>
                    {filteredProductsForMovement.map((product) => (
                      <option key={product.id} value={product.id}>{product.product_name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="movement-component" className="text-[10px] text-slate-400 block mb-1">Component Type</label>
                  <select
                    id="movement-component"
                    required
                    value={movementComponentType}
                    onChange={(event) => setMovementComponentType(event.target.value)}
                    disabled={!movementProductId || movementComponentTypes.length === 0}
                    className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white disabled:opacity-50"
                  >
                    <option value="">
                      {!movementProductId
                        ? "-- Select Product First --"
                        : movementComponentTypes.length === 0
                          ? "-- No Component Types Assigned --"
                          : "-- Select Component Type --"}
                    </option>
                    {movementComponentTypes.map((componentType) => (
                      <option key={componentType} value={componentType}>{componentType}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="movement-quantity" className="text-[10px] text-slate-400 block mb-1">Quantity (whole number)</label>
                  <input
                    id="movement-quantity"
                    type="number"
                    required
                    min="1"
                    max="2147483647"
                    step="1"
                    value={movementQuantity}
                    onChange={(event) => setMovementQuantity(event.target.value)}
                    className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block mb-1">Recorded By</label>
                  <p className="rounded-lg border border-slate-800 bg-[#0b0f19] p-2.5 text-xs text-emerald-300 normal-case">
                    {actorName || "Signed-in account unavailable"}
                  </p>
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <label htmlFor="movement-remarks" className="text-[10px] text-slate-400 block mb-1">Additional Remarks (optional)</label>
                  <textarea
                    id="movement-remarks"
                    rows={2}
                    value={movementRemarks}
                    onChange={(event) => setMovementRemarks(event.target.value)}
                    className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white normal-case"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={movementSubmitting || !actorName}
                className={`rounded-lg px-4 py-2.5 text-xs font-bold text-white transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  movementAction === "IN" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-amber-600 hover:bg-amber-700"
                }`}
              >
                {movementSubmitting ? "Saving..." : `Save Stock ${movementAction}`}
              </button>
            </form>
          </div>
        )}

        {/* TAB 1: INVENTORY BALANCE */}
        {activeTab === "balance" && (
          <div className="space-y-4">
            <div className="bg-[#121827] border border-slate-800 p-3 sm:p-4 rounded-xl grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Filter by Party</label>
                <select
                  value={balPartyId}
                  onChange={(e) => {
                    setBalPartyId(e.target.value);
                    setBalProductId("");
                  }}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                >
                  <option value="">-- All Parties --</option>
                  {partiesList.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Filter by Product</label>
                <select
                  value={balProductId}
                  onChange={(e) => setBalProductId(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                  disabled={!balPartyId}
                >
                  <option value="">-- All Products --</option>
                  {filteredProductsForBal.map((prod) => (
                    <option key={prod.id} value={prod.id}>{prod.product_name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="bg-[#121827] border border-slate-800 p-4 sm:p-6 rounded-2xl shadow-xl space-y-6">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <h2 className="text-sm sm:text-md font-bold text-white">Current Inventory Stock Balance</h2>
                <div className="flex gap-2 w-full sm:w-auto">
                  <button
                    onClick={() => exportExcel(getStockBalanceExportRows(), "Inventory_Balance")}
                    className="flex-1 sm:flex-none px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg transition text-center"
                  >
                    Excel
                  </button>
                  <button
                    onClick={() =>
                      exportPDF(
                        "Warehouse Inventory Stock Balance",
                        ["Party Name", "Product Name", "Component Type", "ML / GM", "Qty", "Remarks"],
                        filteredStockBalances.map((stock) => [
                          stock.party_name || "General",
                          stock.product_name || "General",
                          stock.component_type.toUpperCase(),
                          getStockBalanceCapacity(stock),
                          stock.quantity,
                          getStockBalanceRemarks(stock),
                        ])
                      )
                    }
                    className="flex-1 sm:flex-none px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg transition text-center"
                  >
                    PDF
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto -mx-4 sm:mx-0">
                <div className="inline-block min-w-full align-middle px-4 sm:px-0">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-[#0b0f19] text-slate-400 uppercase font-semibold">
                      <tr>
                        <th className="p-3">Party Name</th>
                        <th className="p-3">Product Name</th>
                        <th className="p-3">Component Type</th>
                        <th className="p-3 text-amber-400">Available Quantity</th>
                        <th className="p-3">Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {filteredStockBalances.map((stk) => (
                        <tr key={stk.id} className="hover:bg-slate-800/50">
                          <td className="p-3 font-bold text-white">{stk.party_name}</td>
                          <td className="p-3 text-emerald-400">{stk.product_name || "General"}</td>
                          <td className="p-3 uppercase text-indigo-300">{stk.component_type}</td>
                          <td className="p-3 font-mono font-bold text-amber-800 whitespace-nowrap">{stk.quantity} Pcs</td>
                          <td className="p-3 text-slate-400">{getStockBalanceRemarks(stk)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: STOCK IN HISTORY */}
        {activeTab === "stock_in" && (
          <div className="space-y-6">
            {/* Stock IN Filters */}
            <div className="bg-[#121827] border border-slate-800 p-3 sm:p-4 rounded-xl grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Filter by Party</label>
                <select
                  value={inPartyId}
                  onChange={(e) => {
                    setInPartyId(e.target.value);
                    setInProductId("");
                  }}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                >
                  <option value="">-- All Parties --</option>
                  {partiesList.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Filter by Product</label>
                <select
                  value={inProductId}
                  onChange={(e) => setInProductId(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                  disabled={!inPartyId}
                >
                  <option value="">-- All Products --</option>
                  {filteredProductsForIn.map((prod) => (
                    <option key={prod.id} value={prod.id}>{prod.product_name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">From Date</label>
                <input
                  type="date"
                  value={inStartDate}
                  onChange={(e) => setInStartDate(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">To Date</label>
                <input
                  type="date"
                  value={inEndDate}
                  onChange={(e) => setInEndDate(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
                />
              </div>
            </div>

            {/* Stock IN History Table */}
            <div className="bg-[#121827] border border-slate-800 p-4 sm:p-6 rounded-2xl shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <h2 className="text-sm sm:text-md font-bold text-white">Stock IN History Log</h2>
                <div className="flex gap-2 w-full sm:w-auto">
                  <button
                    onClick={() => exportExcel(getStockLogExportRows(filteredStockInLogs), "Stock_IN_History")}
                    className="flex-1 sm:flex-none px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg transition text-center"
                  >
                    Excel
                  </button>
                  <button
                    onClick={() =>
                      exportPDF(
                        "Warehouse Stock IN Log",
                        ["Party", "Product", "Component", "Quantity", "Remarks", "Timestamp"],
                        filteredStockInLogs.map((l) => [l.party_name, l.product_name || "N/A", formatStockInComponent(l), `${l.quantity} Pcs`, l.remarks, new Date(l.created_at).toLocaleString()])
                      )
                    }
                    className="flex-1 sm:flex-none px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg transition text-center"
                  >
                    PDF
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto -mx-4 sm:mx-0">
                <div className="inline-block min-w-full align-middle px-4 sm:px-0">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-[#0b0f19] text-slate-400 uppercase font-semibold">
                      <tr>
                        <th className="p-3">Party & Product</th>
                        <th className="p-3">Component</th>
                        <th className="p-3 text-emerald-400">Quantity IN</th>
                        <th className="p-3">Remarks</th>
                        <th className="p-3">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {filteredStockInLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-800/50">
                          <td className="p-3">
                            <div className="font-bold text-white">{log.party_name}</div>
                            <div className="text-[10px] text-emerald-400">{log.product_name || "N/A"}</div>
                          </td>
                          <td className="p-3 text-indigo-300">{formatStockInComponent(log)}</td>
                          <td className="p-3 font-mono font-bold text-emerald-300 whitespace-nowrap">{log.quantity} Pcs</td>
                          <td className="p-3 text-slate-400">{log.remarks}</td>
                          <td className="p-3 text-slate-400 whitespace-nowrap">{new Date(log.created_at).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: STOCK OUT HISTORY */}
        {activeTab === "stock_out" && (
          <div className="space-y-4">
            <div className="bg-[#121827] border border-slate-800 p-3 sm:p-4 rounded-xl grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Filter by Party</label>
                <select
                  value={outPartyId}
                  onChange={(e) => {
                    setOutPartyId(e.target.value);
                    setOutProductId("");
                  }}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                >
                  <option value="">-- All Parties --</option>
                  {partiesList.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Filter by Product</label>
                <select
                  value={outProductId}
                  onChange={(e) => setOutProductId(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2.5 text-xs text-white"
                  disabled={!outPartyId}
                >
                  <option value="">-- All Products --</option>
                  {filteredProductsForOut.map((prod) => (
                    <option key={prod.id} value={prod.id}>{prod.product_name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[10px] text-slate-400 block mb-1">From Date</label>
                <input
                  type="date"
                  value={outStartDate}
                  onChange={(e) => setOutStartDate(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">To Date</label>
                <input
                  type="date"
                  value={outEndDate}
                  onChange={(e) => setOutEndDate(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
                />
              </div>
            </div>

            <div className="bg-[#121827] border border-slate-800 p-4 sm:p-6 rounded-2xl shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <h2 className="text-sm sm:text-md font-bold text-white">Stock OUT History Log</h2>
                <div className="flex gap-2 w-full sm:w-auto">
                  <button
                    onClick={() => exportExcel(getStockLogExportRows(filteredStockOutLogs), "Stock_OUT_History")}
                    className="flex-1 sm:flex-none px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg transition text-center"
                  >
                    Excel
                  </button>
                  <button
                    onClick={() =>
                      exportPDF(
                        "Warehouse Stock OUT Log",
                        ["Party", "Product", "Component", "Quantity", "Remarks", "Timestamp"],
                        filteredStockOutLogs.map((l) => [l.party_name, l.product_name || "N/A", l.component_type.toUpperCase(), `${l.quantity} Pcs`, l.remarks, new Date(l.created_at).toLocaleString()])
                      )
                    }
                    className="flex-1 sm:flex-none px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg transition text-center"
                  >
                    PDF
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto -mx-4 sm:mx-0">
                <div className="inline-block min-w-full align-middle px-4 sm:px-0">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-[#0b0f19] text-slate-400 uppercase font-semibold">
                      <tr>
                        <th className="p-3">Party & Product</th>
                        <th className="p-3">Component</th>
                        <th className="p-3 text-amber-400">Quantity OUT</th>
                        <th className="p-3">Remarks</th>
                        <th className="p-3">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {filteredStockOutLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-800/50">
                          <td className="p-3">
                            <div className="font-bold text-white">{log.party_name}</div>
                            <div className="text-[10px] text-emerald-400">{log.product_name || "N/A"}</div>
                          </td>
                          <td className="p-3 uppercase text-indigo-300">{log.component_type}</td>
                          <td className="p-3 font-mono font-bold text-amber-300 whitespace-nowrap">{log.quantity} Pcs</td>
                          <td className="p-3 text-slate-400">{log.remarks}</td>
                          <td className="p-3 text-slate-400 whitespace-nowrap">{new Date(log.created_at).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}
        {activeTab === "pdf_documents" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-800 bg-[#121827] p-4 sm:p-6 shadow-xl">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-sm font-bold text-white sm:text-md">PDF Documents</h2>
                  <p className="mt-1 text-xs normal-case text-slate-400">
                    Upload a PDF to extract an editable table, filter each column, and download the filtered rows as a PDF.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <label className="cursor-pointer rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-blue-700">
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      multiple
                      disabled={pdfUploading}
                      onChange={handlePdfUpload}
                      className="hidden"
                    />
                    {pdfParsingDocumentId ? "Extracting table..." : pdfUploading ? "Uploading..." : "+ Upload PDF"}
                  </label>
                  {pdfDocuments.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={downloadPdfJson}
                        className="rounded-lg border border-emerald-700/60 bg-emerald-950/30 px-4 py-2 text-xs font-bold text-emerald-300 transition hover:bg-emerald-950/60"
                      >
                        Download JSON
                      </button>
                      <button
                        type="button"
                        onClick={clearPdfDocuments}
                        className="rounded-lg border border-rose-700/60 bg-rose-950/30 px-4 py-2 text-xs font-bold text-rose-300 transition hover:bg-rose-950/60"
                      >
                        Clear All
                      </button>
                    </>
                  )}
                </div>
              </div>

              {pdfError && (
                <p role="alert" className="mt-4 rounded-lg border border-amber-700/50 bg-amber-950/30 p-3 text-xs normal-case text-amber-300">
                  {pdfError}
                </p>
              )}
            </div>

            {pdfLoading ? (
              <div className="rounded-2xl border border-slate-800 bg-[#121827]/50 px-6 py-16 text-center">
                <p className="text-sm font-bold text-slate-300">Loading PDF documents...</p>
              </div>
            ) : pdfDocuments.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-700 bg-[#121827]/50 px-6 py-16 text-center">
                <div className="text-4xl">📄</div>
                <p className="mt-3 text-sm font-bold text-slate-300">No PDF files uploaded</p>
                <p className="mt-1 text-xs normal-case text-slate-500">Upload a PDF to extract its rows into an editable, filterable table.</p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs normal-case text-slate-400">
                    {pdfDocuments.length} PDF {pdfDocuments.length === 1 ? "document" : "documents"}
                  </p>
                  <div className="flex rounded-lg border border-slate-700 bg-[#121827] p-1">
                    <button
                      type="button"
                      onClick={() => setPdfLayout("table")}
                      className={`rounded-md px-3 py-1.5 text-xs font-bold ${
                        pdfLayout === "table" ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                      }`}
                    >
                      Table
                    </button>
                    <button
                      type="button"
                      onClick={() => setPdfLayout("grid")}
                      className={`rounded-md px-3 py-1.5 text-xs font-bold ${
                        pdfLayout === "grid" ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                      }`}
                    >
                      Grid
                    </button>
                    <button
                      type="button"
                      onClick={() => setPdfLayout("list")}
                      className={`rounded-md px-3 py-1.5 text-xs font-bold ${
                        pdfLayout === "list" ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                      }`}
                    >
                      List
                    </button>
                  </div>
                </div>

                {pdfLayout === "table" ? (
                  <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#121827] shadow-xl">
                    <table className="w-full text-left text-xs text-slate-300">
                      <thead className="bg-[#0b0f19] text-slate-400 uppercase font-semibold">
                        <tr>
                          <th className="p-3">File Name</th>
                          <th className="p-3">Type</th>
                          <th className="p-3 text-amber-400">File Size</th>
                          <th className="p-3">Uploaded At</th>
                          <th className="p-3">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {pdfDocuments.map((document) => (
                          <tr key={document.id} className="hover:bg-slate-800/50">
                            <td className="max-w-xs p-3">
                              <p className="truncate font-bold normal-case text-white" title={document.name}>
                                {document.name}
                              </p>
                              <p className="mt-1 truncate text-[10px] normal-case text-slate-500" title={document.storagePath}>
                                {document.storagePath}
                              </p>
                            </td>
                            <td className="p-3 normal-case text-indigo-300">application/pdf</td>
                            <td className="p-3 font-mono font-bold text-amber-300 whitespace-nowrap">
                              {formatPdfSize(document.size)}
                            </td>
                            <td className="p-3 whitespace-nowrap normal-case text-slate-400">
                              {document.uploadedAt}
                            </td>
                            <td className="p-3">
                              <div className="flex gap-2 whitespace-nowrap">
                                <a
                                  href={document.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="rounded-md border border-blue-700/60 px-2 py-1 text-[10px] font-bold text-blue-400 hover:bg-blue-950/40"
                                >
                                  Open
                                </a>
                                <button
                                  type="button"
                                  onClick={() => void convertPdfToTable(document)}
                                  disabled={pdfParsingDocumentId === document.id}
                                  className="rounded-md border border-emerald-700/60 px-2 py-1 text-[10px] font-bold text-emerald-400 hover:bg-emerald-950/40 disabled:cursor-wait disabled:opacity-60"
                                >
                                  {pdfParsingDocumentId === document.id ? "Extracting..." : "Editable table"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removePdfDocument(document.id)}
                                  className="rounded-md border border-slate-700 px-2 py-1 text-[10px] font-bold text-slate-300 hover:border-rose-700 hover:text-rose-300"
                                >
                                  Remove
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className={pdfLayout === "grid" ? "grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" : "grid grid-cols-1 gap-4"}>
                    {pdfDocuments.map((document) => (
                      <article
                        key={document.id}
                        className="overflow-hidden rounded-2xl border border-slate-800 bg-[#121827] shadow-xl"
                      >
                        <div className="flex items-start justify-between gap-3 border-b border-slate-800 p-3">
                          <div className="min-w-0">
                            <h3 className="truncate text-xs font-bold normal-case text-white" title={document.name}>
                              {document.name}
                            </h3>
                            <p className="mt-1 text-[10px] normal-case text-slate-500">
                              {formatPdfSize(document.size)} · {document.uploadedAt}
                            </p>
                          </div>
                            <div className="flex shrink-0 gap-2">
                              <button
                                type="button"
                                onClick={() => void convertPdfToTable(document)}
                                disabled={pdfParsingDocumentId === document.id}
                                className="rounded-md border border-emerald-700/60 px-2 py-1 text-[10px] font-bold text-emerald-400 hover:bg-emerald-950/40 disabled:cursor-wait disabled:opacity-60"
                              >
                                {pdfParsingDocumentId === document.id ? "Extracting..." : "Editable table"}
                              </button>
                              <button
                                type="button"
                                onClick={() => removePdfDocument(document.id)}
                                className="rounded-md border border-slate-700 px-2 py-1 text-[10px] font-bold text-slate-300 hover:border-rose-700 hover:text-rose-300"
                              >
                                Remove
                              </button>
                            </div>
                        </div>
                        <iframe
                          src={document.url}
                          title={document.name}
                          className={pdfLayout === "grid" ? "h-72 w-full bg-white" : "h-[420px] w-full bg-white"}
                        />
                        <a
                          href={document.url}
                          target="_blank"
                          rel="noreferrer"
                          className="block border-t border-slate-800 px-3 py-2 text-center text-xs font-bold text-blue-400 hover:bg-slate-800/50"
                        >
                          Open in new tab
                        </a>
                      </article>
                    ))}
                  </div>
                )}
                {pdfDocuments.some((document) => pdfTables[document.id]) && (
                  <div className="space-y-4">
                    {pdfDocuments.map((document) => {
                      const table = pdfTables[document.id];
                      if (!table) return null;
                      const visibleRows = table.rows
                        .map((row, rowIndex) => ({ row, rowIndex }))
                        .filter(({ row }) =>
                          table.columns.every((column) =>
                            (row[column] ?? "").toLowerCase().includes(
                              (table.filters[column] ?? "").toLowerCase().trim()
                            )
                          )
                        );
                      const inputQuantityColumn = table.columns.find((column) =>
                        /^(quantity|qty)$/i.test(column.trim()) ||
                        /quantity|qty/i.test(column)
                      );
                      const inputQuantityTotal = getPdfQuantityTotal(
                        visibleRows.map(({ row }) => row),
                        inputQuantityColumn
                      );
                      const outputQuantityColumn = table.outputColumns.find((column) =>
                        /^(quantity|qty)$/i.test(column.trim()) ||
                        /quantity|qty/i.test(column)
                      );
                      const outputQuantityTotal = getPdfQuantityTotal(
                        table.outputRows,
                        outputQuantityColumn
                      );

                      return (
                        <section
                          key={`table-${document.id}`}
                          className="overflow-hidden rounded-2xl border border-slate-800 bg-[#121827] shadow-xl"
                        >
                          <div className="flex flex-col gap-3 border-b border-slate-800 p-4 sm:flex-row sm:items-center sm:justify-between">
                            <div>
                              <h3 className="text-xs font-bold normal-case text-white">Editable PDF table</h3>
                              <p className="mt-1 truncate text-[10px] normal-case text-slate-500" title={document.name}>
                                {document.name} · showing {visibleRows.length} of {table.rows.length} rows
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => downloadFilteredPdf(document, table)}
                                disabled={visibleRows.length === 0}
                                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Download filtered PDF
                              </button>
                              <button
                                type="button"
                                onClick={() => closePdfTable(document.id)}
                                aria-label={`Close editable table for ${document.name}`}
                                title="Close editable table"
                                className="rounded-lg border border-slate-600 px-3 py-2 text-xs font-bold text-slate-300 transition hover:border-rose-700 hover:bg-rose-950/30 hover:text-rose-300"
                              >
                                Close
                              </button>
                            </div>
                          </div>
                          <div className="max-h-[70vh] overflow-auto">
                            <table className="min-w-full text-left text-xs text-slate-300">
                              <thead className="sticky top-0 z-10 bg-[#0b0f19] text-slate-300">
                                <tr>
                                  {table.columns.map((column) => (
                                    <th key={column} className="min-w-40 border-b border-slate-700 p-3 font-semibold">
                                      {column}
                                    </th>
                                  ))}
                                </tr>
                                <tr>
                                  {table.columns.map((column) => (
                                    <th key={`filter-${column}`} className="border-b border-slate-700 p-2">
                                      <input
                                        type="search"
                                        aria-label={`Filter ${column}`}
                                        placeholder={`Filter ${column}`}
                                        value={table.filters[column] ?? ""}
                                        onChange={(event) =>
                                          updatePdfFilter(document.id, column, event.target.value)
                                        }
                                        className="w-full rounded-md border border-slate-700 bg-[#121827] px-2 py-1.5 text-[11px] font-normal normal-case text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                                      />
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-800">
                                {visibleRows.map(({ row, rowIndex }) => (
                                  <tr key={`${document.id}-row-${rowIndex}`} className="hover:bg-slate-800/40">
                                    {table.columns.map((column) => (
                                      <td key={`${rowIndex}-${column}`} className="min-w-40 p-2">
                                        {(row[column] ?? "").includes("\n") ? (
                                          <textarea
                                            aria-label={`${column}, row ${rowIndex + 1}`}
                                            value={row[column] ?? ""}
                                            rows={2}
                                            onChange={(event) =>
                                              updatePdfCell(document.id, rowIndex, column, event.target.value)
                                            }
                                            className="w-full resize-y rounded border border-transparent bg-transparent px-1 py-1 text-xs normal-case text-slate-200 focus:border-emerald-600 focus:bg-[#0b0f19] focus:outline-none"
                                          />
                                        ) : (
                                          <input
                                            type="text"
                                            aria-label={`${column}, row ${rowIndex + 1}`}
                                            value={row[column] ?? ""}
                                            onChange={(event) =>
                                              updatePdfCell(document.id, rowIndex, column, event.target.value)
                                            }
                                            className="w-full rounded border border-transparent bg-transparent px-1 py-1 text-xs normal-case text-slate-200 focus:border-emerald-600 focus:bg-[#0b0f19] focus:outline-none"
                                          />
                                        )}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                                {visibleRows.length === 0 && (
                                  <tr>
                                    <td colSpan={table.columns.length} className="p-8 text-center normal-case text-slate-500">
                                      No rows match these filters.
                                    </td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                          {inputQuantityTotal && (
                            <div className="border-t border-slate-800 px-4 py-3 text-right">
                              <span className="text-xs font-bold text-amber-300">
                                Total Input Quantity: {inputQuantityTotal}
                              </span>
                            </div>
                          )}
                          {table.outputColumns.length > 0 && table.outputRows.length > 0 && (
                            <div className="border-t border-slate-800">
                              <div className="border-b border-slate-800 px-4 py-3">
                                <h3 className="text-xs font-bold normal-case text-white">
                                  Outputs (Production)
                                </h3>
                              </div>
                              <div className="max-h-[50vh] overflow-auto">
                                <table className="min-w-full text-left text-xs text-slate-300">
                                  <thead className="sticky top-0 z-10 bg-[#0b0f19] text-slate-300">
                                    <tr>
                                      {table.outputColumns.map((column) => (
                                        <th
                                          key={`output-header-${column}`}
                                          className="min-w-40 border-b border-slate-700 p-3 font-semibold"
                                        >
                                          {column}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-800">
                                    {table.outputRows.map((row, rowIndex) => (
                                      <tr
                                        key={`output-row-${rowIndex}`}
                                        className="hover:bg-slate-800/40"
                                      >
                                        {table.outputColumns.map((column) => (
                                          <td
                                            key={`output-${rowIndex}-${column}`}
                                            className="min-w-40 p-3 normal-case text-slate-200"
                                          >
                                            {row[column] ?? ""}
                                          </td>
                                        ))}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                                  {outputQuantityTotal && (
                                    <div className="border-t border-slate-800 px-4 py-3 text-right">
                                      <span className="text-xs font-bold text-emerald-300">
                                        Total Output Quantity: {outputQuantityTotal}
                                      </span>
                                    </div>
                                  )}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {activeTab === "transportation_rent" && (
          <TransportationRentPanel mode="viewer" />
        )}
        {masterDataDraft && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4"
            onClick={(event) => {
              if (event.target === event.currentTarget && !masterDataSaving) {
                setMasterDataDraft(null);
                setMasterDataError(null);
              }
            }}
          >
            <form
              onSubmit={handleSaveMasterData}
              className="w-full max-w-md space-y-4 rounded-2xl border border-slate-700 bg-[#121827] p-6 shadow-2xl"
            >
              <h2 className="text-lg font-bold text-white">
                {masterDataDraft.id ? "Edit" : "Add"} {masterDataDraft.kind}
              </h2>
              <label className="block text-xs text-slate-300">
                {masterDataDraft.kind === "party" ? "Party name" : "Product name"}
                <input
                  autoFocus
                  required
                  value={masterDataDraft.name}
                  onChange={(event) =>
                    setMasterDataDraft({ ...masterDataDraft, name: event.target.value })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm text-white"
                />
              </label>
              {masterDataDraft.kind === "party" ? (
                <label className="block text-xs text-slate-300">
                  Party code (optional)
                  <input
                    value={masterDataDraft.code}
                    onChange={(event) =>
                      setMasterDataDraft({ ...masterDataDraft, code: event.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm uppercase text-white"
                  />
                </label>
              ) : (
                <label className="block text-xs text-slate-300">
                  Party
                  <select
                    required
                    value={masterDataDraft.partyId}
                    onChange={(event) =>
                      setMasterDataDraft({ ...masterDataDraft, partyId: event.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm text-white"
                  >
                    <option value="">Select party</option>
                    {partiesList.map((party) => (
                      <option key={party.id} value={party.id}>{party.name}</option>
                    ))}
                  </select>
                </label>
              )}
              {masterDataError && (
                <p role="alert" className="text-xs text-rose-300">{masterDataError}</p>
              )}
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  disabled={masterDataSaving}
                  onClick={() => {
                    setMasterDataDraft(null);
                    setMasterDataError(null);
                  }}
                  className="w-1/2 rounded-xl bg-slate-700 py-2 text-xs font-bold text-white disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={masterDataSaving}
                  className="w-1/2 rounded-xl bg-emerald-700 py-2 text-xs font-bold text-white disabled:opacity-50"
                >
                  {masterDataSaving ? "Saving..." : masterDataDraft.id ? "Update" : "Save"}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}