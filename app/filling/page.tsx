"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { useAppAuth } from "@/components/AuthGate";
import { supabase } from "@/lib/supabase";
import { subscribeToProductChanges } from "@/lib/subscribe-to-product-changes";
import { getPartyProductMrpErrorMessage } from "@/lib/party-product-mrp";
import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

interface Party {
  id: string;
  name: string;
  code?: string;
}

interface MasterCartonOption {
  id: string;
  carton_count: number | null;
  carton_name: string | null;
  alert_threshold?: number | null;
}

const normalizeMasterCartonOption = (option: {
  id: string;
  carton_count: number | string | null;
  carton_name?: string | null;
  alert_threshold?: number | null;
}): MasterCartonOption => {
  const rawCount = String(option.carton_count ?? "").trim();
  const numericCount = /^\d+$/.test(rawCount) ? Number(rawCount) : null;
  return {
    id: option.id,
    carton_count: numericCount !== null && Number.isSafeInteger(numericCount) && numericCount > 0
      ? numericCount
      : null,
    carton_name: option.carton_name?.trim() || (rawCount && numericCount === null ? rawCount : null),
    alert_threshold: option.alert_threshold ?? null,
  };
};

const getMasterCartonOptionLabel = (option: MasterCartonOption) =>
  option.carton_name || `Carton #${option.carton_count}`;

interface MasterCartonProductSetting {
  carton_count: number;
  carton_pcs: number | null;
}

const isMissingCartonPcsColumnError = (error: unknown) => {
  if (typeof error !== "object" || error === null) return false;
  const details = error as { code?: unknown; message?: unknown; details?: unknown };
  const message = `${details.message ?? ""} ${details.details ?? ""}`.toLowerCase();
  return (
    (details.code === "42703" || message.includes("schema cache")) &&
    message.includes("carton_pcs")
  );
};

const isMissingCartonNameColumnError = (error: unknown) => {
  if (typeof error !== "object" || error === null) return false;
  const details = error as { code?: unknown; message?: unknown; details?: unknown };
  const message = `${details.message ?? ""} ${details.details ?? ""}`.toLowerCase();
  return (
    message.includes("carton_name") &&
    (details.code === "42703" ||
      details.code === "PGRST204" ||
      message.includes("schema cache") ||
      message.includes("does not exist"))
  );
};

const isCartonPcsMigrationRequiredError = (error: unknown) => {
  if (isMissingCartonPcsColumnError(error)) return true;
  if (!(error instanceof Error)) return false;
  return error.message.toLowerCase().includes("pcs per carton cannot be saved yet");
};

const cartonPcsMigrationMessage =
  "Pcs per carton cannot be saved yet. Apply supabase/migrations/20261025000000_add_master_carton_pcs_per_product.sql in Supabase first.";

const getMasterCartonErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const details = error as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
    const message = typeof details.message === "string" ? details.message : "";
    const code = typeof details.code === "string" ? ` (${details.code})` : "";
    const extra = typeof details.details === "string" ? ` ${details.details}` : "";
    const hint = typeof details.hint === "string" ? ` Hint: ${details.hint}` : "";
    if (message || extra || hint) return `${message}${code}${extra}${hint}`.trim();
  }
  return fallback;
};

const getDefaultWarehousePartyId = (partyList: Party[]) =>
  partyList.find((party) => party.name.trim().toLowerCase() === "nigehban")?.id ??
  partyList.find((party) => party.name.toLowerCase().includes("nigehban"))?.id ??
  "";

interface Product {
  id: string;
  product_name: string;
  party_id: string;
}

interface ComponentWeightItem {
  component_type: string;
  pcs_requested: number;
  weight_10_pcs_grams: number;
  theoretical_weight_kg: number;
  actual_issued_weight_kg?: number;
}

interface BomComponentRequirement {
  component_type: string;
  qty_per_unit: number;
  available_stock: number;
  weight_10_pcs_grams: number;
}

interface ProductBomRow {
  component_type?: string | null;
  component_name?: string | null;
  ml_capacity?: number | null;
  capacity_unit?: "ML" | "GM" | null;
  weight_10_pcs_grams?: number | null;
  qty_per_unit?: number | null;
  quantity?: number | null;
}

interface InventoryRow {
  component_type?: string | null;
  product_id?: string | null;
  quantity?: number | null;
}

interface WarehousePackagingStock {
  component_type: string;
  quantity: number;
  carton_count?: number | null;
  carton_name?: string | null;
}

interface WarehousePackagingStockRow {
  component_type: string | null;
  quantity: number | null;
  product_id: string | null;
  carton_count: number | null;
  carton_name?: string | null;
}

interface PrintedPackagingReceipt {
  id: string;
  component_type: string;
  batch_no: string;
  mfg_date: string;
  exp_date: string;
  mrp: number;
  quantity: number;
  created_at: string;
}

interface FillingRequest {
  id: string;
  batch_no: string | null;
  req_code?: string;
  mfg_date: string;
  exp_date: string;
  retail_price: number;
  pack_size?: number | null;
  pack_unit?: "ML" | "GM" | string | null;
  room_number?: number | null;
  master_carton_count?: number | null;
  master_carton_pcs?: number | null;
  master_cartons_required?: number | null;
  master_carton_option_id?: string | null;
  dispatch_tracking_no?: string | null;
  plan_pcs?: number;
  nigehban_pcs?: number;
  source_warehouse?: string | null;
  source_warehouse_party_id?: string | null;
  master_carton_warehouse?: string | null;
  master_carton_warehouse_party_id?: string | null;
  party_id?: string;
  product_id?: string;
  party_name: string;
  product_name: string;
  pcs_requested: number;
  required_date: string;
  total_weight_kg?: number;
  actual_dispatched_weight_kg?: number;
  requested_at?: string;
  dispatched_at?: string;
  received_at?: string;
  status: "PENDING_WAREHOUSE" | "DISPATCHED_BY_WAREHOUSE" | "RECEIVED_BY_FILLING_INCHARGE" | "RECEIVED_AND_VERIFIED";
  created_at?: string;
  components?: ComponentWeightItem[];
}

interface FillingBatchTrackerEntry {
  id: string;
  party_id: string;
  product_id: string;
  party_name: string;
  product_name: string;
  batch_no: string;
  created_at: string;
}

const getRequiredMasterCartonCount = (request: FillingRequest) =>
  request.master_cartons_required ??
  (request.master_carton_pcs && request.master_carton_pcs > 0 && request.pcs_requested > 0
    ? Math.ceil(request.pcs_requested / request.master_carton_pcs)
    : null);

const getRequestComponentsLabel = (request: FillingRequest) =>
  request.components?.length
    ? request.components
      .map((component) => `${component.component_type}: ${component.pcs_requested.toLocaleString()} pcs`)
      .join("\n")
    : "N/A";

const omitAllocationSourceFields = (request: FillingRequest) => {
  const visibleRequest = { ...request };
  delete visibleRequest.plan_pcs;
  delete visibleRequest.nigehban_pcs;
  delete visibleRequest.source_warehouse;
  delete visibleRequest.source_warehouse_party_id;
  return visibleRequest;
};

export default function FillingInchargePage() {
  const { profile } = useAppAuth();
  const [partiesList, setPartiesList] = useState<Party[]>([]);
  const [productsList, setProductsList] = useState<Product[]>([]);
  const [masterCartonOptions, setMasterCartonOptions] = useState<MasterCartonOption[]>([]);
  const [masterCartonOptionsError, setMasterCartonOptionsError] = useState<string | null>(null);
  const [fillingRequests, setFillingRequests] = useState<FillingRequest[]>([]);
  const [trackedBatchEntries, setTrackedBatchEntries] = useState<FillingBatchTrackerEntry[]>([]);
  const [trackedBatchEntriesError, setTrackedBatchEntriesError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [masterCartonSettingExists, setMasterCartonSettingExists] = useState(false);
  const [masterCartonSettingLoading, setMasterCartonSettingLoading] = useState(false);
  const [masterCartonSettingError, setMasterCartonSettingError] = useState<string | null>(null);
  const cartonLookupSequence = useRef(0);

  const [batchNo, setBatchNo] = useState<string>("");
  const [fixedBatchQty, setFixedBatchQty] = useState<number | null>(null);
  const [mfgDate, setMfgDate] = useState<string>(new Date().toISOString().split("T")[0]);
  const [expDate, setExpDate] = useState<string>("");
  const [retailPrice, setRetailPrice] = useState<string>("");
  const [retailPriceLoading, setRetailPriceLoading] = useState(false);
  const [retailPriceError, setRetailPriceError] = useState<string | null>(null);
  const [productPackSize, setProductPackSize] = useState<number | null>(null);
  const [productPackUnit, setProductPackUnit] = useState<"ML" | "GM">("ML");
  const [roomNumber, setRoomNumber] = useState("");
  const [masterCartonCount, setMasterCartonCount] = useState("");
  const [selectedMasterCartonName, setSelectedMasterCartonName] = useState("");
  const [selectedMasterCartonOptionId, setSelectedMasterCartonOptionId] = useState("");
  const [masterCartonPcs, setMasterCartonPcs] = useState("");
  const [masterCartonWarehousePartyId, setMasterCartonWarehousePartyId] = useState("");

  const [selectedPartyId, setSelectedPartyId] = useState("");
  const [selectedProductId, setSelectedProductId] = useState("");
  const [pcsRequested, setPcsRequested] = useState<string>("");
  const [requiredDate, setRequiredDate] = useState<string>(new Date().toISOString().split("T")[0]);

  const [productBomPreview, setProductBomPreview] = useState<BomComponentRequirement[]>([]);
  const [warehousePackagingStock, setWarehousePackagingStock] = useState<WarehousePackagingStock[]>([]);
  const [warehousePackagingStockError, setWarehousePackagingStockError] = useState<string | null>(null);
  const [warehousePackagingStockNotice, setWarehousePackagingStockNotice] = useState<string | null>(null);
  const [warehouseCartonNameColumnAvailable, setWarehouseCartonNameColumnAvailable] = useState(true);
  const [warehousePackagingStockLoading, setWarehousePackagingStockLoading] = useState(false);
  const [stockErrorMsg, setStockErrorMsg] = useState<string | null>(null);
  const [maxPossiblePcs, setMaxPossiblePcs] = useState<number | null>(null);
  const [selectedRequestForModal, setSelectedRequestForModal] = useState<FillingRequest | null>(null);
  const [printedPackagingReceipts, setPrintedPackagingReceipts] = useState<PrintedPackagingReceipt[]>([]);
  const [printedPackagingLoading, setPrintedPackagingLoading] = useState(false);
  const [printedPackagingError, setPrintedPackagingError] = useState<string | null>(null);
  const [selectedPrintedPackagingReceiptId, setSelectedPrintedPackagingReceiptId] = useState("");
  const packagingStockLookupSequence = useRef(0);

  const [filterPartyId, setFilterPartyId] = useState("");
  const [filterProductName, setFilterProductName] = useState("");
  const [filterBatchNo, setFilterBatchNo] = useState("");
  const [filterStartDate, setFilterStartDate] = useState("");
  const [filterEndDate, setFilterEndDate] = useState("");

  const fetchLiveSupabaseData = useCallback(async () => {
    try {
      const { data: partyData, error: partyError } = await supabase.from("parties").select("*");
      if (partyError) throw partyError;
      if (partyData) {
        setPartiesList(partyData);
        const defaultWarehouseId = getDefaultWarehousePartyId(partyData);
        setMasterCartonWarehousePartyId((current) => current || defaultWarehouseId);
      }

      const { data: prodData, error: productsError } = await supabase.from("products").select("*");
      if (productsError) throw productsError;
      if (prodData) setProductsList(prodData);

      const { data: cartonOptions, error: cartonOptionsError } = await supabase
        .from("master_carton_options")
        .select("id, carton_count, carton_name, alert_threshold")
        .order("carton_count");
      if (cartonOptionsError) {
        if (isMissingCartonNameColumnError(cartonOptionsError)) {
          const legacyOptions = await supabase
            .from("master_carton_options")
            .select("id, carton_count, alert_threshold")
            .order("carton_count");
          if (legacyOptions.error) {
            setMasterCartonOptionsError(legacyOptions.error.message);
            console.error("Master Carton options fetch error:", legacyOptions.error.message);
          } else {
            setMasterCartonOptions(
              (legacyOptions.data ?? []).map((option) =>
                normalizeMasterCartonOption({ ...option, carton_name: null })
              )
            );
            setMasterCartonOptionsError(null);
          }
        } else {
          setMasterCartonOptionsError(cartonOptionsError.message);
          console.error("Master Carton options fetch error:", cartonOptionsError.message);
        }
      } else {
        setMasterCartonOptionsError(null);
        setMasterCartonOptions((cartonOptions ?? []).map(normalizeMasterCartonOption));
      }

      const { data: reqData, error: reqErr } = await supabase
        .from("filling_requests")
        .select("*");
      if (reqErr) throw reqErr;
      if (reqData) setFillingRequests(reqData as FillingRequest[]);

      const { data: trackerData, error: trackerError } = await supabase
        .from("filling_batch_tracker_entries")
        .select("id, party_id, product_id, party_name, product_name, batch_no, created_at")
        .order("created_at", { ascending: false });
      if (trackerError) {
        setTrackedBatchEntriesError(trackerError.message);
        console.error("Could not load tracked filling batch numbers:", trackerError.message);
      } else {
        setTrackedBatchEntries(trackerData ?? []);
        setTrackedBatchEntriesError(null);
      }
    } catch (error) {
      console.error("Could not refresh filling page data:", error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(fetchLiveSupabaseData);
  }, [fetchLiveSupabaseData]);

  useEffect(
    () => subscribeToProductChanges(() => void fetchLiveSupabaseData()),
    [fetchLiveSupabaseData]
  );

  useEffect(() => {
    const channel = supabase
      .channel("filling-batch-tracker-updates")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "filling_batch_tracker_entries" },
        () => void fetchLiveSupabaseData()
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "filling_requests" },
        () => void fetchLiveSupabaseData()
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [fetchLiveSupabaseData]);

  useEffect(() => {
    const lookupSequence = ++packagingStockLookupSequence.current;
    if (!selectedProductId || !masterCartonWarehousePartyId) {
      return;
    }

    let disposed = false;
    let requestSequence = 0;
    const fetchWarehousePackagingStock = async () => {
      const requestId = ++requestSequence;
      setWarehousePackagingStockLoading(true);
      setWarehousePackagingStockError(null);
      setWarehousePackagingStockNotice(null);
      try {
        const stockResult = await supabase
          .from("inventory")
          .select("component_type, quantity, product_id, carton_count, carton_name")
          .eq("party_id", masterCartonWarehousePartyId);
        let data = stockResult.data as WarehousePackagingStockRow[] | null;
        let error = stockResult.error;
        let cartonNameColumnAvailable = true;
        if (isMissingCartonNameColumnError(error)) {
          const legacyResult = await supabase
            .from("inventory")
            .select("component_type, quantity, product_id, carton_count")
            .eq("party_id", masterCartonWarehousePartyId);
          data = legacyResult.data as WarehousePackagingStockRow[] | null;
          error = legacyResult.error;
          cartonNameColumnAvailable = false;
        }
        if (error) throw error;
        if (disposed || lookupSequence !== packagingStockLookupSequence.current || requestId !== requestSequence) return;
        if (!cartonNameColumnAvailable) {
          setWarehouseCartonNameColumnAvailable(false);
          setWarehousePackagingStockNotice(
            "Supabase migration 20261029000000_add_named_master_carton_stock.sql is needed to separate cartons by name. Showing the total master-carton stock for this product."
          );
        } else {
          setWarehouseCartonNameColumnAvailable(true);
        }

        const productRows = ((data ?? []) as WarehousePackagingStockRow[]).filter(
          (row) => row.product_id === selectedProductId || !row.product_id
        );
        const stockByComponentAndNumber = new Map<string, WarehousePackagingStock>();
        for (const row of productRows) {
          const componentType = String(row.component_type ?? "").trim().toLowerCase();
          if (!componentType) continue;
          const cartonCount = row.carton_count == null ? null : Number(row.carton_count);
          const cartonName = typeof row.carton_name === "string" ? row.carton_name.trim() : "";
          const key = `${componentType}:${cartonCount ?? "unspecified"}:${cartonName.toLowerCase()}`;
          const existing = stockByComponentAndNumber.get(key);
          stockByComponentAndNumber.set(key, {
            component_type: componentType,
            carton_count: cartonCount,
            carton_name: cartonName || null,
            quantity: (existing?.quantity ?? 0) + (Number(row.quantity) || 0),
          });
        }
        setWarehousePackagingStock(Array.from(stockByComponentAndNumber.values()));
      } catch (error) {
        if (disposed || lookupSequence !== packagingStockLookupSequence.current || requestId !== requestSequence) return;
        console.error("Could not load warehouse packaging stock:", error);
        setWarehousePackagingStockError(
          getMasterCartonErrorMessage(error, "Could not load carton and tape stock from this warehouse.")
        );
      } finally {
        if (!disposed && lookupSequence === packagingStockLookupSequence.current && requestId === requestSequence) {
          setWarehousePackagingStockLoading(false);
        }
      }
    };

    void fetchWarehousePackagingStock();
    const inventoryChannel = supabase
      .channel(`filling-packaging-stock-${masterCartonWarehousePartyId}-${selectedProductId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "inventory" }, () => {
        void fetchWarehousePackagingStock();
      })
      .subscribe();
    const refreshInterval = window.setInterval(() => {
      void fetchWarehousePackagingStock();
    }, 10000);

    return () => {
      disposed = true;
      window.clearInterval(refreshInterval);
      void supabase.removeChannel(inventoryChannel);
      packagingStockLookupSequence.current += 1;
    };
  }, [masterCartonWarehousePartyId, selectedProductId]);

  const loadPrintedPackagingReceipts = async (
    partyId: string,
    productId: string,
    lookupSequence: number
  ) => {
    setPrintedPackagingLoading(true);
    setPrintedPackagingError(null);
    try {
      const { data, error } = await supabase
        .from("inventory_logs")
        .select("id, component_type, batch_no, mfg_date, exp_date, mrp, quantity, created_at")
        .eq("action_type", "IN")
        .eq("party_id", partyId)
        .eq("product_id", productId)
        .not("batch_no", "is", null)
        .order("created_at", { ascending: false });
      if (error) throw error;
      if (lookupSequence === cartonLookupSequence.current) {
        setPrintedPackagingReceipts((data ?? []) as PrintedPackagingReceipt[]);
        setPrintedPackagingError(null);
      }
    } catch (error) {
      if (lookupSequence === cartonLookupSequence.current) {
        console.error("Could not load received printed packaging:", error);
        setPrintedPackagingError(
          getMasterCartonErrorMessage(error, "Could not load received stickers and boxes for this product.")
        );
      }
    } finally {
      if (lookupSequence === cartonLookupSequence.current) setPrintedPackagingLoading(false);
    }
  };

  // 100% DYNAMIC LIVE STOCK FETCHING FROM SUPABASE INVENTORY TABLE
  const handleProductSelection = async (prodId: string) => {
    const lookupSequence = ++cartonLookupSequence.current;
    setSelectedProductId(prodId);
    setBatchNo("BATCH-");
    setFixedBatchQty(null);
    setMfgDate(new Date().toISOString().split("T")[0]);
    setExpDate("");
    setRetailPrice("");
    setRetailPriceError(null);
    setRetailPriceLoading(Boolean(prodId));
    setStockErrorMsg(null);
    setPcsRequested("");
    setProductBomPreview([]);
    setProductPackSize(null);
    setProductPackUnit("ML");
    setWarehousePackagingStock([]);
    setWarehousePackagingStockError(null);
    setWarehousePackagingStockNotice(null);
    setPrintedPackagingReceipts([]);
    setPrintedPackagingError(null);
    setPrintedPackagingLoading(false);
    setSelectedPrintedPackagingReceiptId("");
    setWarehouseCartonNameColumnAvailable(true);
    setWarehousePackagingStockLoading(false);
    setMasterCartonCount("");
    setSelectedMasterCartonName("");
    setSelectedMasterCartonOptionId("");
    setMasterCartonPcs("");
    setMasterCartonSettingExists(false);
    setMasterCartonSettingError(null);
    setMasterCartonSettingLoading(Boolean(prodId));

    if (!prodId || !selectedPartyId) {
      setMasterCartonSettingLoading(false);
      setRetailPriceLoading(false);
      return;
    }

    await loadPrintedPackagingReceipts(selectedPartyId, prodId, lookupSequence);

    if (lookupSequence !== cartonLookupSequence.current) return;

    try {
      const { data: savedMrp, error: mrpError } = await supabase
        .from("party_product_mrps")
        .select("mrp, batch_qty, batch_no, mfg_date, exp_date")
        .eq("party_id", selectedPartyId)
        .eq("product_id", prodId)
        .maybeSingle();
      if (mrpError) throw mrpError;
      if (lookupSequence === cartonLookupSequence.current) {
        if (savedMrp) {
          setRetailPrice(String(savedMrp.mrp));
          const configuredBatchQty = Number(savedMrp.batch_qty);
          if (Number.isSafeInteger(configuredBatchQty) && configuredBatchQty > 0) {
            setFixedBatchQty(configuredBatchQty);
            setPcsRequested(String(configuredBatchQty));
          }
          if (savedMrp.batch_no) setBatchNo(savedMrp.batch_no);
          if (savedMrp.mfg_date) setMfgDate(savedMrp.mfg_date);
          if (savedMrp.exp_date) setExpDate(savedMrp.exp_date);
        }
      }
    } catch (error) {
      if (lookupSequence === cartonLookupSequence.current) {
        console.error("Could not load the saved party product MRP:", error);
        setRetailPriceError(
          getPartyProductMrpErrorMessage(error, "Could not load this party and product's saved MRP.")
        );
      }
    } finally {
      if (lookupSequence === cartonLookupSequence.current) setRetailPriceLoading(false);
    }

    if (lookupSequence !== cartonLookupSequence.current) return;

    try {
      try {
        const { data: cartonSetting, error: cartonSettingError } = await supabase
          .from("master_carton_product_settings")
          .select("carton_count, carton_pcs")
          .eq("product_id", prodId)
          .maybeSingle();
        let setting = cartonSetting;
        if (cartonSettingError && isMissingCartonPcsColumnError(cartonSettingError)) {
          const { data, error } = await supabase
            .from("master_carton_product_settings")
            .select("carton_count")
            .eq("product_id", prodId)
            .maybeSingle();
          if (error) throw error;
          setting = data ? { ...data, carton_pcs: null } : null;
        } else if (cartonSettingError) {
          throw cartonSettingError;
        }
        if (lookupSequence === cartonLookupSequence.current) {
          setMasterCartonCount(setting ? String(setting.carton_count) : "");
          setMasterCartonPcs(setting?.carton_pcs == null ? "" : String(setting.carton_pcs));
          setMasterCartonSettingExists(Boolean(setting));
          const matchingCartonOption = masterCartonOptions.find(
            (option) => option.carton_count === setting?.carton_count
          );
          setSelectedMasterCartonOptionId(matchingCartonOption?.id ?? "");
          setSelectedMasterCartonName(matchingCartonOption?.carton_name ?? "");
        }
      } catch (err) {
        if (lookupSequence === cartonLookupSequence.current) {
          setMasterCartonSettingError(
            getMasterCartonErrorMessage(err, "Could not load this product's master carton count.")
          );
        }
      }

      // 1. Fetch Product BOM Breakdown
      const { data: bomData, error: bomError } = await supabase
        .from("product_bom")
        .select("*")
        .eq("product_id", prodId);
      if (bomError) throw bomError;
      if (lookupSequence !== cartonLookupSequence.current) return;
      const bomRows = (bomData ?? []) as ProductBomRow[];
      const packSizeBom = bomData?.find(
        (item) => item.component_type?.toLowerCase() === "bottle" && Number(item.ml_capacity) > 0
      ) ?? bomData?.find(
        (item) => item.component_type?.toLowerCase() === "tube" && Number(item.ml_capacity) > 0
      ) ?? bomData?.find((item) => Number(item.ml_capacity) > 0);
      if (packSizeBom) {
        setProductPackSize(Number(packSizeBom.ml_capacity));
        setProductPackUnit(packSizeBom.capacity_unit === "GM" ? "GM" : "ML");
      }

      // 2. Fetch Live Inventory from DB for the selected Party & Product
      const { data: invData, error: inventoryError } = await supabase
        .from("inventory")
        .select("*")
        .eq("party_id", selectedPartyId);
      if (inventoryError) throw inventoryError;
      if (lookupSequence !== cartonLookupSequence.current) return;
      const inventoryRows = (invData ?? []) as InventoryRow[];

      if (bomRows.length > 0) {
        const previewList: BomComponentRequirement[] = bomRows.map((item) => {
          const compType = (item.component_type || item.component_name || "component").trim().toLowerCase();
          const liveStock = inventoryRows
            .filter((inv) =>
              inv.component_type?.trim().toLowerCase() === compType &&
              (inv.product_id === prodId || !inv.product_id)
            )
            .reduce((total, inv) => total + (Number(inv.quantity) || 0), 0);

          return {
            component_type: compType,
            qty_per_unit: Number(item.qty_per_unit ?? item.quantity) > 0
              ? Number(item.qty_per_unit ?? item.quantity)
              : 1,
            available_stock: liveStock, // Live Dynamic Value from DB
            weight_10_pcs_grams: Number(item.weight_10_pcs_grams) || 0,
          };
        });
        setProductBomPreview(previewList);
      } else {
        // Fallback with 0 stock if no BOM is configured
        setProductBomPreview([
          { component_type: "bottle", qty_per_unit: 1, available_stock: 0, weight_10_pcs_grams: 0 },
          { component_type: "cap", qty_per_unit: 1, available_stock: 0, weight_10_pcs_grams: 0 },
          { component_type: "nozzle", qty_per_unit: 1, available_stock: 0, weight_10_pcs_grams: 0 },
          { component_type: "seal", qty_per_unit: 1, available_stock: 0, weight_10_pcs_grams: 0 },
          { component_type: "carton", qty_per_unit: 0.1, available_stock: 0, weight_10_pcs_grams: 0 },
        ]);
      }
    } catch (err) {
      if (lookupSequence === cartonLookupSequence.current) {
        console.error("Error fetching live stock:", err);
        setMasterCartonSettingError(getMasterCartonErrorMessage(err, "Could not load product BOM and inventory."));
      }
    } finally {
      if (lookupSequence === cartonLookupSequence.current) {
        setMasterCartonSettingLoading(false);
      }
    }
  };

  const handlePrintedPackagingSelection = (receiptId: string) => {
    setSelectedPrintedPackagingReceiptId(receiptId);
    const receipt = printedPackagingReceipts.find((item) => item.id === receiptId);
    if (!receipt) return;
    setBatchNo(receipt.batch_no);
    setMfgDate(receipt.mfg_date);
    setExpDate(receipt.exp_date);
    setRetailPrice(String(receipt.mrp));
  };

  const persistMasterCartonSetting = async (
    productId: string,
    cartonCount: number,
    cartonPcs?: number | null
  ) => {
    const payload: { product_id: string; carton_count: number; carton_pcs?: number | null } = {
      product_id: productId,
      carton_count: cartonCount,
    };
    if (cartonPcs !== undefined) payload.carton_pcs = cartonPcs;

    const { data, error } = await supabase
      .from("master_carton_product_settings")
      .insert(payload)
      .select("carton_count, carton_pcs")
      .single();
    if (!error && data) return data as MasterCartonProductSetting;
    if (isMissingCartonPcsColumnError(error)) {
      if (cartonPcs !== undefined) throw new Error(cartonPcsMigrationMessage);
      const { data: countOnlyData, error: countOnlyError } = await supabase
        .from("master_carton_product_settings")
        .insert({ product_id: productId, carton_count: cartonCount })
        .select("carton_count")
        .single();
      if (!countOnlyError && countOnlyData) {
        return { carton_count: countOnlyData.carton_count, carton_pcs: null };
      }
    }

    const { data: existingSetting, error: lookupError } = await supabase
      .from("master_carton_product_settings")
      .select("carton_count, carton_pcs")
      .eq("product_id", productId)
      .maybeSingle();
    let existing = existingSetting;
    if (lookupError && isMissingCartonPcsColumnError(lookupError)) {
      const { data, error } = await supabase
        .from("master_carton_product_settings")
        .select("carton_count")
        .eq("product_id", productId)
        .maybeSingle();
      if (error) throw error;
      existing = data ? { ...data, carton_pcs: null } : null;
    } else if (lookupError) {
      throw lookupError;
    }
    if (existing) {
      const update: { carton_count: number; carton_pcs?: number | null; updated_at: string } = {
        carton_count: existing.carton_count,
        updated_at: new Date().toISOString(),
      };
      if (cartonPcs !== undefined) update.carton_pcs = cartonPcs;
      const { data: updatedSetting, error: updateError } = await supabase
        .from("master_carton_product_settings")
        .update(update)
        .eq("product_id", productId)
        .select("carton_count, carton_pcs")
        .single();
      if (isMissingCartonPcsColumnError(updateError) && cartonPcs !== undefined) {
        throw new Error(cartonPcsMigrationMessage);
      }
      if (isMissingCartonPcsColumnError(updateError)) {
        const { data: countOnlyData, error: countOnlyError } = await supabase
          .from("master_carton_product_settings")
          .update({ carton_count: update.carton_count, updated_at: update.updated_at })
          .eq("product_id", productId)
          .select("carton_count")
          .single();
        if (countOnlyError) throw countOnlyError;
        if (!countOnlyData) throw new Error("The database did not return the saved carton count.");
        return { carton_count: countOnlyData.carton_count, carton_pcs: null };
      }
      if (updateError) throw updateError;
      if (!updatedSetting) throw new Error("The database did not return the saved carton settings.");
      return updatedSetting as MasterCartonProductSetting;
    }
    if (error) throw error;
    throw new Error("The database did not return the saved carton settings.");
  };

  const handleSaveInitialMasterCartonCount = async () => {
    if (
      !selectedProductId ||
      masterCartonSettingExists ||
      !Number(masterCartonCount) ||
      masterCartonSettingLoading
    ) return;

    const trimmedCartonCount = String(masterCartonCount).trim();
    if (!trimmedCartonCount) {
      setMasterCartonSettingError("Please select a valid Master Carton option.");
      return;
    }

    setMasterCartonSettingLoading(true);
    setMasterCartonSettingError(null);
    try {
      const cartonPcs = masterCartonPcs === "" ? undefined : Number(masterCartonPcs);
      if (cartonPcs !== undefined && (!Number.isSafeInteger(cartonPcs) || cartonPcs <= 0)) {
        setMasterCartonSettingError("Enter a whole number of pcs per carton greater than zero.");
        return;
      }
      const cartonCount = Number(trimmedCartonCount);
      if (!Number.isSafeInteger(cartonCount) || cartonCount <= 0) {
        setMasterCartonSettingError("Please select a valid Master Carton option.");
        return;
      }
      const savedSetting = await persistMasterCartonSetting(selectedProductId, cartonCount, cartonPcs);
      if (String(savedSetting.carton_count) !== trimmedCartonCount) setMasterCartonCount(String(savedSetting.carton_count));
      if (savedSetting.carton_pcs != null) setMasterCartonPcs(String(savedSetting.carton_pcs));
      setMasterCartonSettingExists(true);
    } catch (err) {
      if (!isCartonPcsMigrationRequiredError(err)) {
        console.error("Could not save product master carton option:", err);
      }
      setMasterCartonSettingError(
        getMasterCartonErrorMessage(err, "Could not save this product's master carton option.")
      );
    } finally {
      setMasterCartonSettingLoading(false);
    }
  };

  const handleSaveMasterCartonPcs = async () => {
    if (!selectedProductId || !masterCartonSettingExists || masterCartonPcs === "" || masterCartonSettingLoading) return;
    const cartonPcs = Number(masterCartonPcs);
    const cartonCount = Number(masterCartonCount);
    if (!Number.isSafeInteger(cartonPcs) || cartonPcs <= 0) {
      setMasterCartonSettingError("Enter a whole number of pcs per carton greater than zero.");
      return;
    }
    if (!Number.isSafeInteger(cartonCount) || cartonCount <= 0) {
      setMasterCartonSettingError("Select a valid master carton count before saving pcs per carton.");
      return;
    }

    setMasterCartonSettingLoading(true);
    setMasterCartonSettingError(null);
    try {
      const savedSetting = await persistMasterCartonSetting(selectedProductId, cartonCount, cartonPcs);
      setMasterCartonCount(String(savedSetting.carton_count));
      setMasterCartonPcs(savedSetting.carton_pcs == null ? "" : String(savedSetting.carton_pcs));
    } catch (error) {
      if (!isCartonPcsMigrationRequiredError(error)) {
        console.error("Could not save pcs per master carton:", error);
      }
      setMasterCartonSettingError(
        getMasterCartonErrorMessage(error, "Could not save pcs per master carton.")
      );
    } finally {
      setMasterCartonSettingLoading(false);
    }
  };

  const handleQuantityChange = (qtyVal: string) => {
    if (fixedBatchQty !== null) {
      setPcsRequested(String(fixedBatchQty));
      setStockErrorMsg(null);
      setMaxPossiblePcs(null);
      return;
    }
    setPcsRequested(qtyVal);
    setStockErrorMsg(null);
    setMaxPossiblePcs(null);

    if (!qtyVal) return;
    const qty = Number(qtyVal);
    if (!Number.isSafeInteger(qty) || qty <= 0) {
      setStockErrorMsg("Quantity must be a whole number greater than zero.");
      return;
    }
    if (productBomPreview.length === 0) return;

    const shortages: string[] = [];
    let minAllowed = qty;

    productBomPreview.forEach((comp) => {
      const requiredTotal = qty * comp.qty_per_unit;
      if (comp.available_stock < requiredTotal) {
        const diff = requiredTotal - comp.available_stock;
        shortages.push(`${diff} Pcs ${comp.component_type.toUpperCase()}s कम हैं`);
        const possibleForThisComp = Math.floor(comp.available_stock / comp.qty_per_unit);
        if (possibleForThisComp < minAllowed) {
          minAllowed = possibleForThisComp;
        }
      }
    });

    if (shortages.length > 0) {
      setMaxPossiblePcs(minAllowed);
      setStockErrorMsg(
        `आप अभी मैक्सिमम ${minAllowed} Pcs का ऑर्डर लगा सकते हैं! (${shortages.join(", ")})`
      );
    }
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPartyId || !selectedProductId || !pcsRequested || !mfgDate || !expDate || !retailPrice || !roomNumber) {
      return alert("Please fill all required fields including Expiry Date, Retail Price, and Room.");
    }
    if (expDate < mfgDate) {
      return alert("Expiry date must be on or after the manufacturing date.");
    }
    const qty = Number(pcsRequested);
    if (!Number.isSafeInteger(qty) || qty <= 0) {
      return alert("Quantity must be a whole number greater than zero.");
    }
    if (fixedBatchQty !== null && qty !== fixedBatchQty) {
      return alert(`This product's fixed batch quantity is ${fixedBatchQty.toLocaleString()} Pcs.`);
    }

    if (fixedBatchQty !== null) {
      const fixedBatchShortages = productBomPreview
        .filter((component) => component.available_stock < qty * component.qty_per_unit)
        .map((component) => {
          const shortage = Math.ceil(qty * component.qty_per_unit - component.available_stock);
          return `${shortage} Pcs ${component.component_type.toUpperCase()}s short`;
        });
      if (fixedBatchShortages.length > 0) {
        return alert(
          `Order Cannot Be Processed!\n\nThe fixed batch quantity exceeds available stock: ${fixedBatchShortages.join(", ")}.`
        );
      }
    }

    if (stockErrorMsg) {
      return alert(`Order Cannot Be Processed!\n\n${stockErrorMsg}`);
    }

    const cartonCount = masterCartonCount === "" ? null : Number(masterCartonCount);
    const cartonPcs = masterCartonPcs === "" ? null : Number(masterCartonPcs);
    if (
      (cartonCount !== null && (!Number.isSafeInteger(cartonCount) || cartonCount <= 0)) ||
      (cartonPcs !== null && (!Number.isSafeInteger(cartonPcs) || cartonPcs <= 0))
    ) {
      return alert("Enter whole numbers greater than zero for carton values.");
    }
    const requiredCartonQty =
      cartonPcs !== null && cartonPcs > 0 ? Math.ceil(qty / cartonPcs) : null;
    if (requiredCartonQty !== null && !selectedMasterCartonOptionId) {
      return alert("Select a master-carton type so the required cartons can be issued from stock.");
    }
    if (requiredCartonQty !== null && !masterCartonWarehousePartyId) {
      return alert("Select a master-carton warehouse before creating this request.");
    }

    setLoading(true);
    let saveStage = "preparing filling request";
    try {
      const normalizedBatchNo = batchNo.trim();
      if (normalizedBatchNo) {
        saveStage = "checking batch number";
        const { data: existingBatch, error: batchLookupError } = await supabase
          .from("filling_requests")
          .select("id")
          .ilike("batch_no", normalizedBatchNo.replace(/[\\%_]/g, "\\$&"))
          .limit(1);
        if (batchLookupError) throw batchLookupError;
        if (existingBatch?.length) {
          throw new Error("This batch number has already been issued. Enter a new batch number.");
        }
      }

      let savedCartonCount = cartonCount;
      if (
        cartonCount !== null &&
        (!masterCartonSettingExists || cartonPcs !== null)
      ) {
        saveStage = "saving master-carton settings";
        const savedSetting = await persistMasterCartonSetting(selectedProductId, cartonCount, cartonPcs);
        savedCartonCount = savedSetting.carton_count;
        setMasterCartonCount(String(savedSetting.carton_count));
        if (savedSetting.carton_pcs != null) setMasterCartonPcs(String(savedSetting.carton_pcs));
        setMasterCartonSettingExists(true);
      }

      const partyObj = partiesList.find((p) => p.id === selectedPartyId);
      const prodObj = productsList.find((p) => p.id === selectedProductId);
      const masterCartonWarehouseParty = partiesList.find((p) => p.id === masterCartonWarehousePartyId);
      const qty = Number(pcsRequested);
      const resolvedCartonPcs = cartonPcs ?? (Number.isFinite(qty) && qty > 0 && Number.isFinite(Number(masterCartonPcs)) && Number(masterCartonPcs) > 0 ? Number(masterCartonPcs) : null);
      const effectiveCartonCount =
        savedCartonCount ??
        (resolvedCartonPcs && qty > 0 ? Math.ceil(qty / resolvedCartonPcs) : null);
      const requiredMasterCartons =
        resolvedCartonPcs && qty > 0 ? Math.ceil(qty / resolvedCartonPcs) : null;

      const generatedComponents: ComponentWeightItem[] = productBomPreview.map((comp) => ({
        component_type: comp.component_type,
        pcs_requested: qty * comp.qty_per_unit,
        weight_10_pcs_grams: comp.weight_10_pcs_grams,
        theoretical_weight_kg: (qty * comp.qty_per_unit * comp.weight_10_pcs_grams) / 10000,
      }));

      const totalWeight = generatedComponents.reduce((sum, c) => sum + c.theoretical_weight_kg, 0);

      const payload: Record<string, unknown> = {
        batch_no: normalizedBatchNo || null,
        req_code: normalizedBatchNo || null,
        mfg_date: mfgDate,
        exp_date: expDate,
        retail_price: parseFloat(retailPrice) || 0,
        pack_size: productPackSize,
        pack_unit: productPackUnit,
        room_number: Number(roomNumber),
        master_carton_count: effectiveCartonCount,
        master_carton_pcs: resolvedCartonPcs,
        master_cartons_required: requiredMasterCartons,
        master_carton_option_id: selectedMasterCartonOptionId || null,
        master_carton_warehouse: masterCartonWarehouseParty?.name ?? null,
        master_carton_warehouse_party_id: masterCartonWarehouseParty?.id ?? null,
        party_id: selectedPartyId,
        product_id: selectedProductId,
        party_name: partyObj?.name || "N/A",
        product_name: prodObj?.product_name || "N/A",
        pcs_requested: qty,
        required_date: requiredDate,
        total_weight_kg: totalWeight,
        requested_at: new Date().toLocaleString(),
        status: "PENDING_WAREHOUSE",
        components: generatedComponents,
      };

      saveStage = "inserting filling request";
      let res = await supabase.from("filling_requests").insert([payload]);

      if (
        res.error &&
        (res.error.message ?? "").includes("master_cartons_required")
      ) {
        delete payload.master_cartons_required;
        res = await supabase.from("filling_requests").insert([payload]);
      }

      if (res.error && res.error.message?.includes("components")) {
        delete payload.components;
        res = await supabase.from("filling_requests").insert([payload]);
      }

      if (res.error) throw res.error;

      alert(`Filling Requisition (Batch: ${normalizedBatchNo || "N/A"}) Saved Successfully!`);

      void fetchLiveSupabaseData();

      setSelectedPartyId("");
      setSelectedProductId("");
      setPrintedPackagingReceipts([]);
      setPrintedPackagingError(null);
      setSelectedPrintedPackagingReceiptId("");
      setRoomNumber("");
      setMasterCartonCount("");
      setMasterCartonSettingExists(false);
      setMasterCartonSettingError(null);
      setMasterCartonPcs("");
      setSelectedMasterCartonOptionId("");
      setSelectedMasterCartonName("");
      const defaultWarehouseId = getDefaultWarehousePartyId(partiesList);
      setMasterCartonWarehousePartyId(defaultWarehouseId);
      setPcsRequested("");
      setFixedBatchQty(null);
      setRetailPrice("");
      setExpDate("");
      setStockErrorMsg(null);
      setProductBomPreview([]);
      setProductPackSize(null);
      setProductPackUnit("ML");
      setBatchNo("");
    } catch (err) {
      alert(`Database Save Error (${saveStage}): ${getMasterCartonErrorMessage(err, "Could not save the filling request.")}`);
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmReceived = async (reqId: string) => {
    if (!confirm("Have you verified the weight of the entire material received from the warehouse?")) return;

    setLoading(true);
    try {
      const receiveTimestamp = new Date().toLocaleString();

      const { error } = await supabase
        .from("filling_requests")
        .update({
          status: "RECEIVED_BY_FILLING_INCHARGE",
          received_at: receiveTimestamp,
        })
        .eq("id", reqId);

      if (error) throw error;

      alert("Material Received & Verified Successfully!");
      fetchLiveSupabaseData();
    } catch (err) {
      alert("Update Error: " + getMasterCartonErrorMessage(err, "Could not confirm receipt."));
    } finally {
      setLoading(false);
    }
  };

  const exportExcel = (data: Record<string, unknown>[], fileName: string) => {
    const normalizedPartyKey = Object.keys(data[0] ?? {}).find((key) =>
      ["party", "party name", "party_name"].includes(key.toLowerCase().replace(/_/g, " ").trim())
    );
    const partyNames = Array.from(new Set(
      data.map((row) => String(normalizedPartyKey ? row[normalizedPartyKey] ?? "" : "").trim()).filter(Boolean)
    ));
    const partyHeading = partyNames.length === 1 ? partyNames[0] : partyNames.length > 1 ? "Multiple Parties" : "All Parties";
    const worksheet = XLSX.utils.aoa_to_sheet([[partyHeading], [fileName]]);
    XLSX.utils.sheet_add_json(worksheet, data, { origin: "A4" });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Report");
    XLSX.writeFile(workbook, `${fileName}_${new Date().toISOString().split("T")[0]}.xlsx`);
  };

  const exportPDF = (
    title: string,
    headers: string[],
    body: (string | number)[][],
    orientation: "portrait" | "landscape" = "portrait"
  ) => {
    const doc = new jsPDF({ orientation });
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
      headStyles: { fillColor: [217, 119, 6] },
      styles: { fontSize: 8 },
    });

    doc.save(`${title.toLowerCase().replace(/\s+/g, "_")}_${new Date().toISOString().split("T")[0]}.pdf`);
  };

  const selectedFilterParty = partiesList.find((party) => party.id === filterPartyId);
  const filterRecord = (request: FillingRequest) => {
    if (selectedFilterParty) {
      const requestPartyMatches = request.party_id
        ? request.party_id === selectedFilterParty.id
        : request.party_name.trim().toLowerCase() === selectedFilterParty.name.trim().toLowerCase();
      if (!requestPartyMatches) return false;
    }
    if (
      filterProductName &&
      request.product_name.trim().toLowerCase() !== filterProductName.trim().toLowerCase()
    ) return false;

    const requestBatchNo = request.batch_no?.trim() || request.req_code?.trim() || "";
    if (filterBatchNo && requestBatchNo !== filterBatchNo) return false;

    const createdAt = request.created_at || request.requested_at;
    if (createdAt) {
      const itemDate = new Date(createdAt).toISOString().split("T")[0];
      if (filterStartDate && itemDate < filterStartDate) return false;
      if (filterEndDate && itemDate > filterEndDate) return false;
    }
    return true;
  };

  const filteredProductsForSelect = productsList.filter((p) => p.party_id === selectedPartyId);
  const filterProducts = Array.from(new Set([
    ...productsList
      .filter((product) => !selectedFilterParty || product.party_id === selectedFilterParty.id)
      .map((product) => product.product_name.trim()),
    ...fillingRequests
      .filter((request) => !selectedFilterParty || (
        request.party_id
          ? request.party_id === selectedFilterParty.id
          : request.party_name.trim().toLowerCase() === selectedFilterParty.name.trim().toLowerCase()
      ))
      .map((request) => request.product_name.trim()),
  ].filter(Boolean))).sort((a, b) => a.localeCompare(b));
  const filterBatchNumbers = Array.from(new Set(
    fillingRequests
      .filter((request) => {
        if (selectedFilterParty && !(request.party_id
          ? request.party_id === selectedFilterParty.id
          : request.party_name.trim().toLowerCase() === selectedFilterParty.name.trim().toLowerCase())) {
          return false;
        }
        return !filterProductName ||
          request.product_name.trim().toLowerCase() === filterProductName.trim().toLowerCase();
      })
      .map((request) => request.batch_no?.trim() || request.req_code?.trim() || "")
      .filter(Boolean)
  )).sort((a, b) => a.localeCompare(b));
  const filteredRequestsList = fillingRequests.filter((r) =>
    filterRecord(r)
  );

  const requestedQty = Number(pcsRequested);
  const enteredPcsPerCarton = Number(masterCartonPcs);
  const computedCartonQty =
    Number.isFinite(requestedQty) && requestedQty > 0 && Number.isFinite(enteredPcsPerCarton) && enteredPcsPerCarton > 0
      ? Math.ceil(requestedQty / enteredPcsPerCarton)
      : null;
  const masterCartonWarehouseParty = partiesList.find((p) => p.id === masterCartonWarehousePartyId);
  const autoCartonSummary =
    computedCartonQty !== null
      ? {
        cartons: computedCartonQty,
        pcsPerCarton: enteredPcsPerCarton,
        masterWarehouse: masterCartonWarehouseParty?.name ?? "Not selected",
      }
      : null;
  const selectedMasterCartonThreshold =
    Number(masterCartonCount) > 0
      ? masterCartonOptions.find((option) => option.carton_count === Number(masterCartonCount))?.alert_threshold ?? null
      : computedCartonQty !== null
        ? masterCartonOptions.find((option) => option.carton_count === computedCartonQty)?.alert_threshold ?? null
        : null;
  const selectedMasterCartonAlert =
    selectedMasterCartonThreshold !== null &&
    Number(masterCartonCount || computedCartonQty || 0) <= selectedMasterCartonThreshold &&
    Number(masterCartonCount || computedCartonQty || 0) > 0;
  const getWarehouseComponentStock = (matches: (componentType: string) => boolean) =>
    warehousePackagingStock
      .filter((item) => matches(item.component_type.trim().toLowerCase().replace(/[\s-]+/g, "_")))
      .reduce((total, item) => total + item.quantity, 0);
const trimmedMasterCartonCount = String(masterCartonCount ?? "").trim();
  const trimmedMasterCartonName = selectedMasterCartonName.trim().toLowerCase();
  const selectedProductName = productsList
    .find((product) => product.id === selectedProductId)
    ?.product_name.trim().toLowerCase();
  const masterCartonInventoryRows = warehousePackagingStock.filter((item) => {
    const compType = String(item.component_type ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    return ["carton", "cartons", "master_carton", "master_cartons", "master_carton_box", "master_carton_boxes"].includes(compType);
  });
  const selectedNamedCartonRows = masterCartonInventoryRows.filter((item) => {
    const itemCartonName = item.carton_name?.trim().toLowerCase() ?? "";
    return itemCartonName && (
      itemCartonName === trimmedMasterCartonName ||
      itemCartonName === trimmedMasterCartonCount.toLowerCase() ||
      itemCartonName === selectedProductName
    );
  });
  const legacyNamedCartonRows = masterCartonInventoryRows.filter((item) =>
    !item.carton_name?.trim() &&
    ["", "1"].includes(String(item.carton_count ?? "").trim())
  );
  const masterCartonStockRows = !warehouseCartonNameColumnAvailable
    ? masterCartonInventoryRows
    : trimmedMasterCartonName
      ? selectedNamedCartonRows.length > 0
        ? selectedNamedCartonRows
        : legacyNamedCartonRows
      : masterCartonInventoryRows.filter((item) => {
        const itemCartonCount = String(item.carton_count ?? "").trim().toLowerCase();
        return !itemCartonCount || itemCartonCount === trimmedMasterCartonCount.toLowerCase();
      });
  const masterCartonStock = masterCartonStockRows
    .reduce((total, item) => total + (Number(item.quantity) || 0), 0);
  const usingLegacyNamedCartonStock =
    warehouseCartonNameColumnAvailable &&
    Boolean(trimmedMasterCartonName) &&
    selectedNamedCartonRows.length === 0 &&
    legacyNamedCartonRows.length > 0;
  const tapeStock = getWarehouseComponentStock((componentType) => componentType === "tape" || componentType.endsWith("_tape"));
  const tapeBomRequirement = productBomPreview.find((component) => {
    const normalizedType = component.component_type.trim().toLowerCase().replace(/[\s-]+/g, "_");
    return normalizedType === "tape" || normalizedType.endsWith("_tape");
  });
  const requestedTapeQuantity =
    tapeBomRequirement && Number.isFinite(requestedQty) && requestedQty > 0
      ? requestedQty * tapeBomRequirement.qty_per_unit
      : null;
  const masterCartonShortage =
    computedCartonQty !== null ? Math.max(0, computedCartonQty - masterCartonStock) : null;
  const tapeShortage =
    requestedTapeQuantity !== null ? Math.max(0, requestedTapeQuantity - tapeStock) : null;

  return (
    <div className="min-h-screen bg-[#0b0f19] text-slate-100 p-3 sm:p-6 font-sans space-y-6">
      <div className="border-b border-slate-800 pb-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 max-w-7xl mx-auto">
        <div>
          <span className="text-xs font-semibold text-amber-400 uppercase tracking-wider">
            FILLING & PACKAGING INCHARGE PORTAL
          </span>
          <h1 className="text-xl sm:text-2xl font-extrabold text-white mt-1">Material Requisition & Weight Verification</h1>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          {profile?.role === "admin" && (
            <Link
              href="/admin"
              className="w-full rounded-xl border border-slate-600 bg-slate-800 px-3 py-2 text-center text-xs font-bold text-slate-200 hover:bg-slate-700 sm:w-auto"
            >
              ← Admin Dashboard
            </Link>
          )}
          <Link
            href="/filling/mrp"
            className="w-full rounded-xl border border-amber-700/70 bg-amber-950/30 px-3 py-2 text-center text-xs font-bold text-amber-200 hover:bg-amber-900/50 sm:w-auto"
          >
            Manage Party / Product MRP
          </Link>
          <span className="w-full rounded-xl border border-slate-700 bg-slate-800/60 px-3 py-2 text-center text-xs font-bold text-slate-400 sm:w-auto">
            ↩ Returns / Damage — Coming Soon
          </span>
          <button
            onClick={() => {
              setLoading(true);
              void fetchLiveSupabaseData();
            }}
            className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-center text-xs font-bold text-slate-200 hover:bg-slate-700 sm:w-auto"
          >
            🔄 Refresh Live Supabase Data
          </button>
        </div>
      </div>

      <div className="max-w-7xl mx-auto space-y-6">
        <div className="bg-[#121827] border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl space-y-6">
          <h2 className="text-sm sm:text-md font-bold text-slate-200 flex items-center gap-2">
            <span className="bg-amber-600 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs shrink-0">
              1
            </span>
            Create Material Requisition PO (Batch & Pricing Details)
          </h2>

          <form onSubmit={handleCreateRequest} className="space-y-4">
            {selectedPartyId && selectedProductId && (
              <div className="rounded-xl border border-cyan-800/70 bg-cyan-950/20 p-3">
                <label className="block text-xs font-semibold text-cyan-200">
                  Warehouse-Received Printed Stickers / Boxes
                  <select
                    value={selectedPrintedPackagingReceiptId}
                    onChange={(event) => handlePrintedPackagingSelection(event.target.value)}
                    disabled={printedPackagingLoading || printedPackagingReceipts.length === 0}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-3 text-xs text-white disabled:opacity-60"
                  >
                    <option value="">
                      {printedPackagingLoading
                        ? "Loading warehouse receipts..."
                        : printedPackagingReceipts.length === 0
                          ? "No warehouse receipts for this product"
                          : "-- Select a received sticker / box batch --"}
                    </option>
                    {printedPackagingReceipts.map((receipt) => (
                      <option key={receipt.id} value={receipt.id}>
                        {receipt.component_type.toUpperCase()} · {receipt.batch_no} · MFG {receipt.mfg_date} · EXP {receipt.exp_date} · MRP Rs. {receipt.mrp} · {receipt.quantity.toLocaleString()} Pcs
                      </option>
                    ))}
                  </select>
                </label>
                {printedPackagingError && (
                  <p role="alert" className="mt-2 text-[10px] text-rose-300">
                    Could not load warehouse packaging details: {printedPackagingError}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void loadPrintedPackagingReceipts(selectedPartyId, selectedProductId, cartonLookupSequence.current)}
                  disabled={printedPackagingLoading}
                  className="mt-2 text-[10px] font-semibold text-cyan-300 hover:text-cyan-200 disabled:opacity-50"
                >
                  Refresh received packaging
                </button>
                {selectedPrintedPackagingReceiptId && (
                  <p className="mt-2 text-[10px] text-cyan-100">
                    Selected warehouse receipt filled Batch No, MFG, EXP and MRP above. Verify these details before saving.
                  </p>
                )}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <label className="text-xs text-slate-400 block mb-1">Batch Number (Optional)</label>
                <input
                  type="text"
                  value={batchNo}
                  onChange={(e) => setBatchNo(e.target.value)}
                  disabled={retailPriceLoading}
                  placeholder="Enter if available"
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-purple-400 font-mono font-bold"
                />
                <button
                  type="button"
                  onClick={() => setBatchNo(`BATCH-${Math.floor(1000 + Math.random() * 9000)}`)}
                  className="mt-1 text-[10px] text-amber-300 hover:text-amber-200"
                >
                  Generate batch number
                </button>
              </div>

              <div>
                <label className="text-xs text-slate-400 block mb-1">Manufacturing Date</label>
                <input
                  type="date"
                  value={mfgDate}
                  onChange={(e) => setMfgDate(e.target.value)}
                  disabled={retailPriceLoading}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                  required
                />
              </div>

              <div>
                <label className="text-xs text-slate-400 block mb-1">Expiry Date</label>
                <input
                  type="date"
                  min={mfgDate || undefined}
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  disabled={retailPriceLoading}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                  required
                />
              </div>

              <div>
                <label className="text-xs text-amber-400 block mb-1">Retail Price (PKR)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={retailPrice}
                  onChange={(e) => {
                    setRetailPrice(e.target.value);
                    setRetailPriceError(null);
                  }}
                  disabled={retailPriceLoading}
                  placeholder="e.g. 450"
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-amber-300 font-mono font-bold"
                  required
                />
                {retailPriceLoading && (
                  <p className="mt-1 text-[10px] text-slate-400">Loading saved party/product MRP...</p>
                )}
                {retailPriceError && (
                  <p role="alert" className="mt-1 text-[10px] text-rose-400">{retailPriceError}</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-4">
              <div>
                <label className="text-xs text-slate-400 block mb-1">Select Party / Company</label>
                <select
                  value={selectedPartyId}
                  onChange={(e) => {
                    setSelectedPartyId(e.target.value);
                    setSelectedProductId("");
                    setFixedBatchQty(null);
                    setPrintedPackagingReceipts([]);
                    setPrintedPackagingError(null);
                    setPrintedPackagingLoading(false);
                    setSelectedPrintedPackagingReceiptId("");
                    setRetailPrice("");
                    setRetailPriceLoading(false);
                    setRetailPriceError(null);
                    cartonLookupSequence.current += 1;
                    setWarehousePackagingStock([]);
                    setWarehousePackagingStockError(null);
                    setWarehousePackagingStockLoading(false);
                    setMasterCartonCount("");
                    setSelectedMasterCartonName("");
                    setSelectedMasterCartonOptionId("");
                    setMasterCartonPcs("");
                    setMasterCartonSettingExists(false);
                    setMasterCartonSettingLoading(false);
                    setMasterCartonSettingError(null);
                    setProductBomPreview([]);
                    setProductPackSize(null);
                    setProductPackUnit("ML");
                  }}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                  required
                >
                  <option value="">-- Select Party --</option>
                  {partiesList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs text-slate-400 block mb-1">Select Product</label>
                <select
                  value={selectedProductId}
                  onChange={(e) => handleProductSelection(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                  required
                  disabled={!selectedPartyId}
                >
                  <option value="">-- Select Product --</option>
                  {filteredProductsForSelect.map((prod) => (
                    <option key={prod.id} value={prod.id}>
                      {prod.product_name}
                    </option>
                  ))}
                </select>
                {selectedProductId && (
                  <p className="mt-1 text-[10px] text-cyan-300">
                    Pack size: {productPackSize ? `${productPackSize} ${productPackUnit}` : "Not set in product BOM"}
                  </p>
                )}
              </div>

              <div>
                <label className="text-xs text-cyan-400 block mb-1">Room</label>
                <select
                  value={roomNumber}
                  onChange={(e) => setRoomNumber(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                  required
                >
                  <option value="">-- Select Room --</option>
                  {[1, 2, 3, 4, 5, 6].map((room) => (
                    <option key={room} value={room}>Room {room}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs text-amber-400 block mb-1">Quantity Requested (Pcs)</label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={pcsRequested}
                  onChange={(e) => handleQuantityChange(e.target.value)}
                  placeholder={fixedBatchQty === null ? "e.g. 3000" : undefined}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-amber-300 font-mono font-bold"
                  required
                  disabled={!selectedProductId || retailPriceLoading || fixedBatchQty !== null}
                />
                {fixedBatchQty !== null && (
                  <p className="mt-1 text-[10px] text-amber-300">
                    Fixed quantity for this product: {fixedBatchQty.toLocaleString()} Pcs
                  </p>
                )}
              </div>

              <div>
                <label className="text-xs text-indigo-400 block mb-1">Required Date</label>
                <input
                  type="date"
                  value={requiredDate}
                  onChange={(e) => setRequiredDate(e.target.value)}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                  required
                />
              </div>
            </div>

            {autoCartonSummary && (
              <div className="bg-[#0b0f19] border border-emerald-700/50 rounded-xl p-3 text-xs text-slate-200 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-emerald-400 font-bold">
                  Auto Carton / Warehouse Summary
                </div>
                <div className="text-sm font-bold text-emerald-300">
                  {autoCartonSummary.cartons} master carton(s) required for {requestedQty.toLocaleString()} pcs
                </div>
                <div>
                  Approximate Pcs per carton: <span className="font-bold text-white">{autoCartonSummary.pcsPerCarton}</span>
                </div>
                <div>
                  Master carton warehouse: <span className="font-bold text-white">{autoCartonSummary.masterWarehouse}</span>
                </div>
                {selectedMasterCartonThreshold !== null && (
                  <div className={`mt-2 rounded-lg border px-2 py-1.5 ${selectedMasterCartonAlert ? "border-rose-500/50 bg-rose-500/10 text-rose-200" : "border-amber-500/40 bg-amber-500/10 text-amber-200"}`}>
                    {selectedMasterCartonAlert
                      ? `ALERT: Remaining cartons are at or below ${selectedMasterCartonThreshold}. Admin and warehouse team must be notified.`
                      : `Alert threshold set: if remaining cartons fall to ${selectedMasterCartonThreshold} or below, admin/warehouse will be alerted.`}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-xs text-cyan-400 block mb-1">Master Carton</label>
                <select
                  value={
                    selectedMasterCartonOptionId ||
                    (masterCartonOptions.find((option) =>
                      selectedMasterCartonName
                        ? option.carton_name?.toLowerCase() === selectedMasterCartonName.toLowerCase()
                        : option.carton_count !== null && String(option.carton_count) === masterCartonCount
                    )?.id ?? (masterCartonSettingExists && masterCartonCount ? `saved:${masterCartonCount}` : ""))
                  }
                  onChange={(event) => {
                    const option = masterCartonOptions.find((item) => item.id === event.target.value);
                    setMasterCartonSettingError(null);
                    setSelectedMasterCartonOptionId(option?.id ?? "");
                    if (!option) {
                      setSelectedMasterCartonName("");
                      setMasterCartonCount("");
                    } else if (option.carton_name) {
                      setSelectedMasterCartonName(option.carton_name);
                      setMasterCartonCount("");
                    } else {
                      setSelectedMasterCartonName("");
                      setMasterCartonCount(String(option.carton_count));
                    }
                  }}
                  onBlur={handleSaveInitialMasterCartonCount}
                  disabled={!selectedProductId || masterCartonSettingLoading}
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                >
                  <option value="">
                    {selectedProductId ? "-- Select Master Carton Option --" : "-- Select a product first --"}
                  </option>
                  {masterCartonSettingExists &&
                    masterCartonCount &&
                    !masterCartonOptions.some((option) => String(option.carton_count) === masterCartonCount) && (
                      <option value={`saved:${masterCartonCount}`}>{masterCartonCount} cartons (saved)</option>
                    )}
                  {masterCartonOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {getMasterCartonOptionLabel(option)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Pcs per Master Carton</label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={masterCartonPcs}
                  onChange={(event) => {
                    setMasterCartonPcs(event.target.value);
                    setMasterCartonSettingError(null);
                  }}
                  onBlur={handleSaveMasterCartonPcs}
                  disabled={!selectedProductId || masterCartonSettingLoading}
                  placeholder="Enter pcs per carton"
                  className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-3 text-xs text-white"
                />
                {masterCartonSettingExists && masterCartonPcs && (
                  <p className="mt-1 text-[10px] text-slate-400">
                    Saved for this product. Changes are saved when you leave this field.
                  </p>
                )}
              </div>
            </div>
            {masterCartonSettingLoading && (
              <p className="text-[10px] text-slate-400">Loading or saving carton settings...</p>
            )}
            {masterCartonSettingError && (
              <p role="alert" className="text-xs text-rose-400">{masterCartonSettingError}</p>
            )}
            {masterCartonOptionsError && (
              <p role="alert" className="text-xs text-rose-400">
                Could not load carton choices: {masterCartonOptionsError}
              </p>
            )}

            {/* LIVE DYNAMIC STOCK CARDS DISPLAY */}
            {productBomPreview.length > 0 && (
              <div className="bg-[#0b0f19] border border-slate-800 p-4 rounded-xl space-y-2">
                <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider block">
                  📋 Live Supabase Database Inventory Stock Status:
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
                  {productBomPreview.map((comp, idx) => (
                    <div key={idx} className="bg-[#121827] border border-slate-800/80 p-2.5 rounded-lg text-center">
                      <div className="text-[10px] text-slate-400 uppercase">{comp.component_type}</div>
                      <div className="text-xs font-mono font-bold text-white mt-0.5">
                        {pcsRequested ? Number(pcsRequested) * comp.qty_per_unit : 0} Pcs
                      </div>
                      <div className="text-[9px] text-emerald-400 font-bold mt-1">
                        Live Stock: {comp.available_stock} Pcs
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selectedProductId && (
              <div className="bg-[#0b0f19] border border-slate-800 p-4 rounded-xl space-y-3">
                <div>
                  <span className="text-[11px] font-bold text-cyan-300 uppercase tracking-wider block">
                    Master Carton & Tape Stock
                  </span>
                  <span className="text-[10px] text-slate-400">
                    Live stock for this product from the selected master carton warehouse.
                  </span>
                  <select
                    value={masterCartonWarehousePartyId}
                    onChange={(event) => setMasterCartonWarehousePartyId(event.target.value)}
                    aria-label="Master carton stock warehouse"
                    className="mt-2 w-full sm:max-w-sm bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-white"
                  >
                    <option value="">-- Select Master Carton Warehouse --</option>
                    {partiesList.map((party) => (
                      <option key={party.id} value={party.id}>{party.name}</option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10px] text-cyan-300">
                    Selected warehouse: {masterCartonWarehouseParty?.name ?? "None"}
                  </p>
                </div>
                {warehousePackagingStockLoading && (
                  <p className="text-xs text-slate-400">Loading warehouse carton and tape balances...</p>
                )}
                {warehousePackagingStockError && (
                  <p className="text-xs text-rose-400">Could not check warehouse stock: {warehousePackagingStockError}</p>
                )}
                {warehousePackagingStockNotice && (
                  <p className="text-xs text-amber-300">{warehousePackagingStockNotice}</p>
                )}
                {usingLegacyNamedCartonStock && (
                  <p className="text-xs text-amber-300">
                    Showing older unlabelled carton stock for this product. Apply the named-carton migration and re-enter stock to track carton types separately.
                  </p>
                )}
                {!warehousePackagingStockLoading && !warehousePackagingStockError && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className={`rounded-lg border p-3 ${masterCartonShortage !== null && masterCartonShortage > 0 ? "border-rose-500/50 bg-rose-500/10" : "border-slate-700 bg-[#121827]"}`}>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">
                        Master Cartons{selectedMasterCartonName
                          ? ` — ${selectedMasterCartonName}`
                          : masterCartonCount ? ` — ${masterCartonCount}` : ""}
                      </div>
                      <div className="mt-1 text-xs text-slate-200">
                        Available: <strong className="text-white">{masterCartonStock}</strong>
                        {computedCartonQty !== null
                          ? <> | Required: <strong className="text-white">{computedCartonQty}</strong></>
                          : " | Enter pcs per carton to calculate requirement"}
                      </div>
                      {masterCartonShortage !== null && masterCartonShortage > 0 && (
                        <p role="alert" className="mt-2 text-xs font-bold text-rose-300">
                          LOW STOCK: {masterCartonShortage} master carton(s) short for this requisition.
                        </p>
                      )}
                    </div>
                    <div className={`rounded-lg border p-3 ${tapeShortage !== null && tapeShortage > 0 ? "border-rose-500/50 bg-rose-500/10" : "border-slate-700 bg-[#121827]"}`}>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400">Tape</div>
                      <div className="mt-1 text-xs text-slate-200">
                        Available: <strong className="text-white">{tapeStock}</strong>
                        {requestedTapeQuantity !== null
                          ? <> | Required: <strong className="text-white">{requestedTapeQuantity}</strong></>
                          : " | Required quantity is not configured in this product's BOM"}
                      </div>
                      {tapeShortage !== null && tapeShortage > 0 && (
                        <p role="alert" className="mt-2 text-xs font-bold text-rose-300">
                          LOW STOCK: {tapeShortage} tape unit(s) short for this requisition.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {stockErrorMsg && (
              <div className="bg-rose-950/80 border border-rose-800 p-4 rounded-xl text-rose-300 text-xs flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 animate-pulse">
                <div className="font-semibold flex items-center gap-2">
                  <span>⚠️ Inventory Warning:</span>
                  <span>{stockErrorMsg}</span>
                </div>
                {maxPossiblePcs !== null && (
                  <button
                    type="button"
                    onClick={() => handleQuantityChange(maxPossiblePcs.toString())}
                    className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-[10px] shrink-0"
                  >
                    Set Max Available ({maxPossiblePcs} Pcs)
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-amber-600 hover:bg-amber-700 text-white font-bold py-3.5 rounded-xl transition text-xs shadow-lg"
            >
              {loading ? "Saving to Supabase..." : "Send Material Requisition Order To Warehouse"}
            </button>
          </form>
        </div>

        <div className="bg-[#121827] border border-slate-800 p-3 sm:p-4 rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="text-[10px] text-slate-400 block mb-1">Filter by Party</label>
            <select
              value={filterPartyId}
              onChange={(e) => {
                setFilterPartyId(e.target.value);
                setFilterProductName("");
                setFilterBatchNo("");
              }}
              className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
            >
              <option value="">All Parties</option>
              {partiesList.map((party) => (
                <option key={party.id} value={party.id}>{party.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] text-slate-400 block mb-1">Filter by Product</label>
            <select
              value={filterProductName}
              onChange={(e) => {
                setFilterProductName(e.target.value);
                setFilterBatchNo("");
              }}
              className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
            >
              <option value="">All Products</option>
              {filterProducts.map((productName) => (
                <option key={productName} value={productName}>{productName}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] text-slate-400 block mb-1">Filter by Batch No.</label>
            <select
              value={filterBatchNo}
              onChange={(e) => setFilterBatchNo(e.target.value)}
              className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
            >
              <option value="">All Batches</option>
              {filterBatchNumbers.map((batchNoOption) => (
                <option key={batchNoOption} value={batchNoOption}>{batchNoOption}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] text-slate-400 block mb-1">From Date</label>
            <input
              type="date"
              value={filterStartDate}
              onChange={(e) => setFilterStartDate(e.target.value)}
              className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
            />
          </div>

          <div>
            <label className="text-[10px] text-slate-400 block mb-1">To Date</label>
            <input
              type="date"
              value={filterEndDate}
              onChange={(e) => setFilterEndDate(e.target.value)}
              className="w-full bg-[#0b0f19] border border-slate-800 rounded-lg p-2 text-xs text-slate-200"
            />
          </div>
        </div>

        <div className="bg-[#121827] border border-slate-800 p-4 sm:p-6 rounded-2xl shadow-xl space-y-4">
          <div>
            <h2 className="text-sm sm:text-md font-bold text-white">Tracked Batch Numbers</h2>
            <p className="mt-1 text-xs text-slate-400">
              These stay Pending until the matching filling request is confirmed received by filling.
            </p>
          </div>
          {trackedBatchEntriesError && (
            <p role="alert" className="rounded-lg border border-rose-700/50 bg-rose-950/40 p-3 text-xs text-rose-300">
              Tracked batch numbers could not be loaded: {trackedBatchEntriesError}
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-xs text-slate-300">
              <thead className="bg-[#0b0f19] text-slate-400 uppercase font-semibold">
                <tr>
                  <th className="p-3">Company</th>
                  <th className="p-3">Product</th>
                  <th className="p-3">Batch Number</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {trackedBatchEntries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="p-5 text-center text-slate-500">
                      No batch numbers are waiting to be tracked.
                    </td>
                  </tr>
                ) : (
                  trackedBatchEntries.map((entry) => {
                    const matchedRequest = fillingRequests.find(
                      (request) =>
                        request.party_id === entry.party_id &&
                        request.product_id === entry.product_id &&
                        request.batch_no?.trim().toLowerCase() === entry.batch_no.trim().toLowerCase()
                    );
                    const receivedByFilling =
                      matchedRequest?.status === "RECEIVED_BY_FILLING_INCHARGE" ||
                      matchedRequest?.status === "RECEIVED_AND_VERIFIED";

                    return (
                      <tr key={entry.id}>
                        <td className="p-3 font-bold text-white">{entry.party_name}</td>
                        <td className="p-3 text-emerald-300">{entry.product_name}</td>
                        <td className="p-3 font-mono font-bold text-purple-300">{entry.batch_no}</td>
                        <td className="p-3">
                          <span className={`rounded-full border px-2 py-1 font-bold ${
                            receivedByFilling
                              ? "border-emerald-800 bg-emerald-950 text-emerald-300"
                              : "border-amber-800 bg-amber-950 text-amber-300"
                          }`}>
                            {receivedByFilling ? "Done" : "Pending"}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-[#121827] border border-slate-800 p-4 sm:p-6 rounded-2xl shadow-xl space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
            <h2 className="text-sm sm:text-md font-bold text-white">Filling Requests Workflow & Verification Log</h2>
            <div className="flex gap-2 w-full sm:w-auto">
              <button
                onClick={() => exportExcel(
                  filteredRequestsList.map((request) => {
                    const exportRequest = omitAllocationSourceFields(request);
                    delete exportRequest.room_number;
                    return {
                      ...exportRequest,
                      room: request.room_number ? `Room ${request.room_number}` : "N/A",
                      components: getRequestComponentsLabel(request),
                    };
                  }),
                  "Filling_Requests_Log"
                )}
                className="flex-1 sm:flex-none px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg transition text-center"
              >
                Excel
              </button>
              <button
                onClick={() => {
                  exportPDF(
                    "Filling Incharge Material Requisition Log",
                    ["Batch No", "Dispatch Tracking No", "Mfg/Exp", "Retail Price", "Party", "Product", "Components", "Pack Size", "Room", "Pcs", "Carton Number", "Pcs/Carton", "Total Cartons Required", "Master Cartons Warehouse"],
                    filteredRequestsList.map((f) => [
                      f.batch_no || f.req_code || "N/A",
                      f.dispatch_tracking_no || "Pending warehouse dispatch",
                      `Mfg: ${f.mfg_date || "N/A"}\nExp: ${f.exp_date || "N/A"}`,
                      `Rs. ${f.retail_price || 0}`,
                      f.party_name,
                      f.product_name,
                      getRequestComponentsLabel(f),
                      f.pack_size ? `${f.pack_size} ${f.pack_unit || "ML"}` : "N/A",
                      f.room_number ? `Room ${f.room_number}` : "N/A",
                      f.pcs_requested,
                      f.master_carton_count ?? "N/A",
                      f.master_carton_pcs ?? "N/A",
                      getRequiredMasterCartonCount(f) ?? "N/A",
                      f.master_carton_warehouse || "N/A",
                    ]),
                    "landscape"
                  );
                }}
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
                    <th className="p-3">Batch & Pricing</th>
                    <th className="p-3">Party & Product</th>
                    <th className="p-3">Pack Size</th>
                    <th className="p-3">Room</th>
                    <th className="p-3">Pcs</th>
                    <th className="p-3">Master Cartons / Warehouse</th>
                    <th className="p-3 text-indigo-400">Target Wt</th>
                    <th className="p-3 text-amber-400">Scale Wt</th>
                    <th className="p-3">Dates</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {filteredRequestsList.map((req) => (
                    <tr key={req.id} className="hover:bg-slate-800/50">
                      <td className="p-3 whitespace-nowrap">
                        <div className="font-mono text-purple-400 font-bold">{req.batch_no || req.req_code || "N/A"}</div>
                        {req.dispatch_tracking_no && (
                          <div className="mt-1 font-mono text-[10px] font-bold text-cyan-300">
                            Dispatch ID: {req.dispatch_tracking_no}
                          </div>
                        )}
                        <div className="text-[10px] text-amber-300 font-bold mt-0.5">Rs. {req.retail_price || 0}</div>
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-white">{req.party_name}</div>
                        <div className="text-[10px] text-emerald-400">{req.product_name}</div>
                      </td>
                      <td className="p-3 whitespace-nowrap font-mono font-bold text-cyan-300">
                        {req.pack_size ? `${req.pack_size} ${req.pack_unit || "ML"}` : "N/A"}
                      </td>
                      <td className="p-3 whitespace-nowrap font-bold text-cyan-300">
                        {req.room_number ? `Room ${req.room_number}` : "N/A"}
                      </td>
                      <td className="p-3 font-mono font-bold text-amber-300 whitespace-nowrap">{req.pcs_requested} Pcs</td>
                      <td className="p-3 text-[10px] text-slate-300 whitespace-nowrap">
                        <div>Carton number: {req.master_carton_count ?? "—"} | {req.master_carton_pcs ?? "—"} pcs/carton</div>
                        <div className="font-bold text-cyan-300">
                          Required for batch: {getRequiredMasterCartonCount(req) ?? "—"} cartons
                        </div>
                        <div>Master Carton Warehouse: {req.master_carton_warehouse || "—"}</div>
                      </td>
                      <td className="p-3 font-mono font-bold text-indigo-300 whitespace-nowrap">
                        {(req.total_weight_kg || 0).toFixed(2)} Kg
                      </td>
                      <td className="p-3 font-mono font-bold text-amber-300 whitespace-nowrap">
                        {req.actual_dispatched_weight_kg
                          ? `${req.actual_dispatched_weight_kg.toFixed(2)} Kg`
                          : "Pending"}
                      </td>
                      <td className="p-3 text-slate-300 text-[10px] space-y-0.5 whitespace-nowrap">
                        <div>Req: {req.required_date}</div>
                        <div className="text-emerald-400">Mfg: {req.mfg_date}</div>
                        <div className="text-rose-400">Exp: {req.exp_date}</div>
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <div className="mb-1">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold inline-block ${req.status === "RECEIVED_BY_FILLING_INCHARGE"
                                ? "bg-emerald-950 text-emerald-400 border border-emerald-800"
                                : req.status === "DISPATCHED_BY_WAREHOUSE"
                                  ? "bg-blue-950 text-blue-400 border border-blue-800"
                                  : "bg-amber-950 text-amber-400 border border-amber-800"
                              }`}
                          >
                            {req.status}
                          </span>
                        </div>
                      </td>
                      <td className="p-3 text-right space-y-2 whitespace-nowrap">
                        <button
                          onClick={() => {
                            const requestWithComponents = req.components?.length
                              ? req
                              : {
                                ...req,
                                components: (() => {
                                  const q = req.pcs_requested || 1000;
                                  return [
                                    { component_type: "bottle", pcs_requested: q, weight_10_pcs_grams: 122, theoretical_weight_kg: (q * 12.2) / 1000 },
                                    { component_type: "cap", pcs_requested: q, weight_10_pcs_grams: 45, theoretical_weight_kg: (q * 4.5) / 1000 },
                                    { component_type: "nozzle", pcs_requested: q, weight_10_pcs_grams: 15, theoretical_weight_kg: (q * 1.5) / 1000 },
                                    { component_type: "seal", pcs_requested: q, weight_10_pcs_grams: 5, theoretical_weight_kg: (q * 0.5) / 1000 },
                                  ];
                                })(),
                              };
                            setSelectedRequestForModal(requestWithComponents);
                          }}
                          className="px-3 py-1.5 bg-amber-600/30 hover:bg-amber-600 text-amber-300 hover:text-white rounded-lg text-xs font-bold border border-amber-500/30 transition block ml-auto w-full sm:w-auto text-center"
                        >
                          ⚖️ Weights View
                        </button>

                        {req.status === "DISPATCHED_BY_WAREHOUSE" && (
                          <button
                            onClick={() => handleConfirmReceived(req.id)}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition block ml-auto w-full sm:w-auto shadow-md text-center"
                          >
                            ✔ Confirm Receive
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {selectedRequestForModal && (
        <WeightVerificationModal
          isOpen={!!selectedRequestForModal}
          onClose={() => setSelectedRequestForModal(null)}
          req={selectedRequestForModal}
        />
      )}
    </div>
  );
}

function WeightVerificationModal({
  isOpen,
  onClose,
  req,
}: {
  isOpen: boolean;
  onClose: () => void;
  req: FillingRequest;
}) {
  if (!isOpen) return null;

  const componentsList = req.components && req.components.length > 0 ? req.components : [
    { component_type: "bottle", pcs_requested: req.pcs_requested, weight_10_pcs_grams: 122, theoretical_weight_kg: (req.pcs_requested * 12.2) / 1000 },
    { component_type: "cap", pcs_requested: req.pcs_requested, weight_10_pcs_grams: 45, theoretical_weight_kg: (req.pcs_requested * 4.5) / 1000 },
    { component_type: "nozzle", pcs_requested: req.pcs_requested, weight_10_pcs_grams: 15, theoretical_weight_kg: (req.pcs_requested * 1.5) / 1000 },
    { component_type: "seal", pcs_requested: req.pcs_requested, weight_10_pcs_grams: 5, theoretical_weight_kg: (req.pcs_requested * 0.5) / 1000 },
  ];

  const totalTheoreticalKg = componentsList.reduce((sum, c) => sum + (c.theoretical_weight_kg || 0), 0);
  const totalActualKg = componentsList.reduce((sum, c) => sum + (c.actual_issued_weight_kg || 0), 0);

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 z-50 font-sans text-slate-100 overflow-y-auto">
      <div className="bg-[#121827] border border-slate-800 rounded-2xl w-full max-w-3xl p-4 sm:p-6 space-y-6 shadow-2xl my-auto max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-start border-b border-slate-800 pb-4">
          <div>
            <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest">
              Batch No: {req.batch_no || req.req_code || "N/A"} ({req.pcs_requested} Pcs) | Retail Price: Rs. {req.retail_price || 0}
            </span>
            <h2 className="text-lg sm:text-xl font-extrabold text-white">Component Weight Verification Modal</h2>
            <p className="text-xs text-slate-400 mt-1">
              Party: <span className="text-white font-semibold">{req.party_name}</span> | Product:{" "}
              <span className="text-emerald-400 font-semibold">{req.product_name}</span>
              {req.pack_size ? <> | Pack: <span className="text-cyan-300 font-semibold">{req.pack_size} {req.pack_unit || "ML"}</span></> : null}
              {" "} | Room: <span className="text-cyan-300 font-semibold">{req.room_number ? `Room ${req.room_number}` : "N/A"}</span>
              {" "} | Mfg:{" "}
              <span className="text-indigo-300">{req.mfg_date}</span> | Exp: <span className="text-rose-300">{req.exp_date}</span>
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white font-bold text-lg p-1">
            ✕
          </button>
        </div>

        <div className="overflow-x-auto -mx-4 sm:mx-0">
          <div className="inline-block min-w-full align-middle px-4 sm:px-0">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-[#0b0f19] text-slate-400 uppercase font-semibold">
                <tr>
                  <th className="p-3">Component Item</th>
                  <th className="p-3">10 Pcs Grams</th>
                  <th className="p-3 text-indigo-400">Target Wt (Kg)</th>
                  <th className="p-3 text-amber-400">Dispatched Wt (Kg)</th>
                  <th className="p-3 text-right">Variance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {componentsList.map((c, idx) => {
                  const actual = c.actual_issued_weight_kg || 0;
                  const variance = actual - (c.theoretical_weight_kg || 0);

                  return (
                    <tr key={idx} className="hover:bg-slate-800/50">
                      <td className="p-3 font-bold text-white uppercase">{c.component_type}</td>
                      <td className="p-3 font-mono text-slate-400 whitespace-nowrap">{c.weight_10_pcs_grams || 0}g</td>
                      <td className="p-3 font-mono font-bold text-indigo-300 whitespace-nowrap">
                        {(c.theoretical_weight_kg || 0).toFixed(2)} Kg
                      </td>
                      <td className="p-3 font-mono font-bold text-amber-300 whitespace-nowrap">
                        {actual > 0 ? `${actual.toFixed(2)} Kg` : "Pending"}
                      </td>
                      <td className="p-3 text-right font-mono font-bold whitespace-nowrap">
                        {actual > 0 ? (
                          <span className={variance >= 0 ? "text-emerald-400" : "text-rose-400"}>
                            {variance >= 0 ? `+${variance.toFixed(2)}` : variance.toFixed(2)} Kg
                          </span>
                        ) : (
                          <span className="text-slate-500">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-[#0b0f19] border-t border-slate-800 font-bold text-white">
                <tr>
                  <td colSpan={2} className="p-3 text-right">
                    TOTAL WEIGHT:
                  </td>
                  <td className="p-3 font-mono text-indigo-400 whitespace-nowrap">{totalTheoreticalKg.toFixed(2)} Kg</td>
                  <td className="p-3 font-mono text-amber-400 whitespace-nowrap">{totalActualKg > 0 ? `${totalActualKg.toFixed(2)} Kg` : `${totalTheoreticalKg.toFixed(2)} Kg`}</td>
                  <td className="p-3 text-right font-mono text-emerald-400 whitespace-nowrap">
                    {totalActualKg > 0 ? `${(totalActualKg - totalTheoreticalKg).toFixed(2)} Kg` : "0.00 Kg"}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            onClick={onClose}
            className="w-full sm:w-auto px-5 py-2.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold rounded-xl transition text-center"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}