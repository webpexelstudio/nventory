"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, Eye, Share2, X } from "lucide-react";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { supabase } from "@/lib/supabase";

const HOUR_SLOTS = [
  "10:00", "11:00", "12:00", "13:00", "15:00", "16:00", "17:00", "18:00", "19:00",
];

type OptionType = "room" | "incharge";
type TrendPeriod = "daily" | "weekly" | "monthly";

interface ProductionTrendPoint {
  key: string;
  label: string;
  production: number;
  productionWithTarget: number;
  target: number;
  reportCount: number;
  targetReportCount: number;
}

interface ProductionOption {
  id: string;
  option_type: OptionType;
  name: string;
  assigned_incharge?: string | null;
}

interface ProductionParty {
  id: string;
  name: string;
}

interface ProductionProduct {
  id: string;
  party_id: string;
  product_name: string;
}

interface ProductionRow {
  incharge_name: string;
  room_number?: number | null;
  room_name?: string | null;
  party_id?: string | null;
  party_name?: string;
  product_id?: string | null;
  filling_request_id?: string;
  requested_pcs?: number;
  remaining_pcs?: number;
  product_name: string;
  batch_no: string;
  retail_price: string;
  mfg_date: string;
  exp_date: string;
  carton_no: string;
  pcs_per_carton: string;
  pcs_weight: string;
  hourly: Record<string, string>;
}

interface ProductionSheet {
  id: string;
  report_date: string;
  room_name: string;
  packing_incharge: string;
  production_incharge: string;
  daily_target: number;
  rows: ProductionRow[];
  created_at: string;
  updated_at: string;
}

interface FillingPurchaseOrder {
  id: string;
  party_id: string | null;
  product_id: string | null;
  room_number: number | null;
  party_name: string;
  product_name: string;
  pcs_requested: number;
  batch_no: string | null;
  retail_price: number | null;
  mfg_date: string | null;
  exp_date: string | null;
  pack_size: number | null;
  pack_unit: string | null;
  master_carton_count: number | null;
  master_carton_pcs: number | null;
}

const normalizeRoomOptionName = (name: string) =>
  name.trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, "");

const emptyRow = (): ProductionRow => ({
  incharge_name: "",
  product_name: "",
  batch_no: "",
  retail_price: "",
  mfg_date: "",
  exp_date: "",
  carton_no: "",
  pcs_per_carton: "",
  pcs_weight: "",
  hourly: Object.fromEntries(HOUR_SLOTS.map((hour) => [hour, ""])),
});

const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

const numericValue = (value: string) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const rowTotal = (row: ProductionRow) =>
  HOUR_SLOTS.reduce((total, hour) => total + numericValue(row.hourly[hour] ?? ""), 0);

const rowCartons = (row: ProductionRow) => {
  const piecesPerCarton = numericValue(row.pcs_per_carton);
  return piecesPerCarton > 0 ? rowTotal(row) / piecesPerCarton : null;
};

const productionRowRoomName = (row: ProductionRow, defaultRoom: string) =>
  row.room_name?.trim() || (row.room_number != null ? `Room ${row.room_number}` : defaultRoom);

const formatCartons = (cartons: number) =>
  Number(cartons.toFixed(2)).toLocaleString(undefined, { maximumFractionDigits: 2 });

const reportTotal = (report: ProductionSheet) =>
  (report.rows ?? []).reduce((total, row) => total + rowTotal(row), 0);

const reportCartons = (report: ProductionSheet) =>
  (report.rows ?? []).reduce((total, row) => total + (rowCartons(row) ?? 0), 0);

const parseReportDate = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
};

const dateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const startOfWeek = (date: Date) => {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
};

const trendBucketKey = (date: Date, period: TrendPeriod) => {
  if (period === "monthly") return dateKey(new Date(date.getFullYear(), date.getMonth(), 1)).slice(0, 7);
  return dateKey(period === "weekly" ? startOfWeek(date) : date);
};

const trendBucketLabel = (date: Date, period: TrendPeriod) => {
  if (period === "monthly") {
    return date.toLocaleDateString(undefined, { month: "short", year: "numeric" });
  }
  const label = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return period === "weekly" ? `Week of ${label}` : label;
};

const formatDay = (date: string) =>
  date ? new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long" }) : "";

const reportTitle = (report: ProductionSheet) =>
  `Production Report - ${report.room_name} - ${report.report_date}`;

const reportShareText = (report: ProductionSheet) => {
  const productLines = (report.rows ?? []).map((row, index) => {
    const hourly = HOUR_SLOTS
      .map((hour) => {
        const value = row.hourly?.[hour]?.trim();
        return value ? `${hour}: ${value}` : null;
      })
      .filter(Boolean)
      .join(" | ");
    const cartons = rowCartons(row);
    const details = [
      `Room: ${productionRowRoomName(row, report.room_name)}`,
      row.party_name ? `Party: ${row.party_name}` : "",
      row.incharge_name ? `Incharge: ${row.incharge_name}` : "",
      row.batch_no ? `Batch: ${row.batch_no}` : "",
      row.retail_price ? `Retail: ${row.retail_price}` : "",
      row.mfg_date ? `MFG: ${row.mfg_date}` : "",
      row.exp_date ? `EXP: ${row.exp_date}` : "",
      row.carton_no ? `Carton no: ${row.carton_no}` : "",
      row.pcs_per_carton ? `Pcs/carton: ${row.pcs_per_carton}` : "",
      row.pcs_weight ? `Pcs weight: ${row.pcs_weight}` : "",
      row.requested_pcs != null ? `Filling PO qty: ${row.requested_pcs.toLocaleString()} pcs` : "",
      row.remaining_pcs != null ? `Remaining PO qty: ${row.remaining_pcs.toLocaleString()} pcs` : "",
    ].filter(Boolean);
    if (hourly) details.push(`Hourly: ${hourly}`);
    details.push(
      `Total: ${rowTotal(row).toLocaleString()} pcs`,
      ...(cartons === null ? [] : [`Cartons made: ${formatCartons(cartons)}`]),
    );
    return `${index + 1}. ${row.product_name || "Product"}\n   ${details.join("\n   ")}`;
  });

  return [
    `*${reportTitle(report)}*`,
    `Date: ${report.report_date} (${formatDay(report.report_date)})`,
    `Room / floor: ${report.room_name}`,
    `Packing incharge: ${report.packing_incharge}`,
    `Filling incharge: ${report.production_incharge}`,
    `Daily target: ${Number(report.daily_target || 0).toLocaleString()} pcs`,
    `Total production: ${reportTotal(report).toLocaleString()} pcs`,
    `Total cartons: ${formatCartons(reportCartons(report))}`,
    "",
    "*Products*",
    ...productLines,
  ].join("\n");
};

const optionLabel: Record<OptionType, string> = {
  room: "Room / Packing floor",
  incharge: "Incharge",
};

export default function ProductionSheetPage() {
  const [reports, setReports] = useState<ProductionSheet[]>([]);
  const [options, setOptions] = useState<ProductionOption[]>([]);
  const [parties, setParties] = useState<ProductionParty[]>([]);
  const [products, setProducts] = useState<ProductionProduct[]>([]);
  const [reportDate, setReportDate] = useState(today());
  const [trendPeriod, setTrendPeriod] = useState<TrendPeriod>("daily");
  const [trendCounts, setTrendCounts] = useState<Record<TrendPeriod, string>>({
    daily: "7",
    weekly: "8",
    monthly: "12",
  });
  const [fillingPODate, setFillingPODate] = useState("");
  const [fillingPOCount, setFillingPOCount] = useState<number | null>(null);
  const [loadingFillingPOs, setLoadingFillingPOs] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [packingIncharge, setPackingIncharge] = useState("");
  const [productionIncharge, setProductionIncharge] = useState("");
  const [dailyTarget, setDailyTarget] = useState("");
  const [rows, setRows] = useState<ProductionRow[]>([emptyRow()]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newOptionType, setNewOptionType] = useState<OptionType>("room");
  const [newOptionName, setNewOptionName] = useState("");
  const [masterEntry, setMasterEntry] = useState<{
    type: "room" | "party" | "product";
    rowIndex: number;
    name: string;
  } | null>(null);
  const [savingMasterEntry, setSavingMasterEntry] = useState(false);
  const [viewingReport, setViewingReport] = useState<ProductionSheet | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fillingPOLookupSequence = React.useRef(0);

  const totalProduction = useMemo(
    () => rows.reduce((total, row) => total + rowTotal(row), 0),
    [rows],
  );

  const savedProductionForRequest = useCallback(
    (requestId: string, excludedReportId: string | null = editingId) =>
      reports
        .filter((report) => report.id !== excludedReportId)
        .reduce(
          (total, report) => total + (report.rows ?? [])
            .filter((row) => row.filling_request_id === requestId)
            .reduce((rowTotalPcs, row) => rowTotalPcs + rowTotal(row), 0),
          0,
        ),
    [reports, editingId],
  );

  const getRemainingForRow = (row: ProductionRow, rowIndex: number) => {
    if (!row.filling_request_id || row.requested_pcs == null) return null;
    const enteredOnSheet = rows
      .slice(0, rowIndex + 1)
      .filter((item) => item.filling_request_id === row.filling_request_id)
      .reduce((total, item) => total + rowTotal(item), 0);
    return Math.max(
      0,
      row.requested_pcs - savedProductionForRequest(row.filling_request_id) - enteredOnSheet,
    );
  };

  const fillingPOBalances = useMemo(() => {
    const requests = new Map<string, ProductionRow>();
    for (const report of reports) {
      for (const row of report.rows ?? []) {
        if (row.filling_request_id && row.requested_pcs != null) {
          requests.set(row.filling_request_id, requests.get(row.filling_request_id) ?? row);
        }
      }
    }
    for (const row of rows) {
      if (row.filling_request_id && row.requested_pcs != null) {
        requests.set(row.filling_request_id, requests.get(row.filling_request_id) ?? row);
      }
    }
    return Array.from(requests, ([requestId, row]) => {
      const producedPcs = savedProductionForRequest(requestId) + rows
        .filter((item) => item.filling_request_id === requestId)
        .reduce((total, item) => total + rowTotal(item), 0);
      return {
        requestId,
        partyName: row.party_name || "—",
        productName: row.product_name || "—",
        requestedPcs: row.requested_pcs ?? 0,
        producedPcs,
        remainingPcs: Math.max(0, (row.requested_pcs ?? 0) - producedPcs),
      };
    }).sort((first, second) =>
      first.partyName.localeCompare(second.partyName) ||
      first.productName.localeCompare(second.productName)
    );
  }, [reports, rows, savedProductionForRequest]);

  const trendCountInput = trendCounts[trendPeriod];
  const parsedTrendCount = Number(trendCountInput);
  const trendCountIsValid =
    Number.isInteger(parsedTrendCount) && parsedTrendCount >= 1 && parsedTrendCount <= 366;
  const defaultTrendCount = trendPeriod === "daily" ? 7 : trendPeriod === "weekly" ? 8 : 12;
  const trendCount = trendCountIsValid ? parsedTrendCount : defaultTrendCount;

  const productionTrend = useMemo(() => {
    const periodCount = trendCount;
    const currentDate = parseReportDate(today()) ?? new Date();
    let firstDate: Date;

    if (trendPeriod === "daily") {
      firstDate = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate() - periodCount + 1);
    } else if (trendPeriod === "weekly") {
      const currentWeek = startOfWeek(currentDate);
      firstDate = new Date(currentWeek.getFullYear(), currentWeek.getMonth(), currentWeek.getDate() - (periodCount - 1) * 7);
    } else {
      firstDate = new Date(currentDate.getFullYear(), currentDate.getMonth() - periodCount + 1, 1);
    }

    const points = Array.from({ length: periodCount }, (_, index): ProductionTrendPoint => {
      const date = trendPeriod === "monthly"
        ? new Date(firstDate.getFullYear(), firstDate.getMonth() + index, 1)
        : new Date(firstDate.getFullYear(), firstDate.getMonth(), firstDate.getDate() + index * (trendPeriod === "weekly" ? 7 : 1));
      return {
        key: trendBucketKey(date, trendPeriod),
        label: trendBucketLabel(date, trendPeriod),
        production: 0,
        productionWithTarget: 0,
        target: 0,
        reportCount: 0,
        targetReportCount: 0,
      };
    });
    const pointsByKey = new Map(points.map((point) => [point.key, point]));

    for (const report of reports) {
      const reportDate = parseReportDate(report.report_date);
      if (!reportDate) continue;
      const point = pointsByKey.get(trendBucketKey(reportDate, trendPeriod));
      if (!point) continue;

      const production = reportTotal(report);
      const target = Number(report.daily_target) || 0;
      point.production += production;
      point.reportCount += 1;
      if (target > 0) {
        point.productionWithTarget += production;
        point.target += target;
        point.targetReportCount += 1;
      }
    }

    return points;
  }, [reports, trendCount, trendPeriod]);

  const productionTrendSummary = useMemo(() => productionTrend.reduce(
    (summary, point) => ({
      production: summary.production + point.production,
      productionWithTarget: summary.productionWithTarget + point.productionWithTarget,
      target: summary.target + point.target,
      targetReportCount: summary.targetReportCount + point.targetReportCount,
    }),
    { production: 0, productionWithTarget: 0, target: 0, targetReportCount: 0 },
  ), [productionTrend]);
  const productionTrendVariance = productionTrendSummary.target > 0
    ? productionTrendSummary.productionWithTarget - productionTrendSummary.target
    : null;
  const productionTrendMax = Math.max(
    1,
    ...productionTrend.flatMap((point) => [point.production, point.target]),
  );
  const formatTrendValue = (value: number) =>
    new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);

  const fetchData = useCallback(async () => Promise.all([
      supabase.from("production_data_sheets").select("*").order("report_date", { ascending: false }).order("updated_at", { ascending: false }),
      supabase.from("production_sheet_options").select("*").order("name"),
      supabase.from("parties").select("id, name").order("name"),
      supabase.from("products").select("id, party_id, product_name").order("product_name"),
    ]), []);

  const applyFetchedData = useCallback((
    reportsResult: Awaited<ReturnType<typeof fetchData>>[0],
    optionsResult: Awaited<ReturnType<typeof fetchData>>[1],
    partiesResult: Awaited<ReturnType<typeof fetchData>>[2],
    productsResult: Awaited<ReturnType<typeof fetchData>>[3],
  ) => {
    setError(null);
    if (reportsResult.error || optionsResult.error) {
      const details = [reportsResult.error, optionsResult.error]
        .filter(Boolean)
        .map((item) => item?.message)
        .join("; ");
      const missingTables: string[] = [];
      if (reportsResult.error?.message.includes("Could not find the table")) {
        missingTables.push("production_data_sheets");
      }
      if (optionsResult.error?.message.includes("Could not find the table")) {
        missingTables.push("production_sheet_options");
      }
      if (missingTables.length > 0) {
        setError(
          `Supabase API cannot find ${missingTables.join(" and ")}. Confirm the full migration ran in the same Supabase project configured for this app, and that both tables exist in public. In SQL Editor run: SELECT to_regclass('public.production_data_sheets'), to_regclass('public.production_sheet_options'); if either result is null, run supabase/migrations/20261111000000_create_production_data_sheets.sql. If both exist, run NOTIFY pgrst, 'reload schema'; check that public is enabled under Supabase Settings > API > Exposed schemas, then refresh this page. API error: ${details}`,
        );
      } else {
        setError(`Production sheets could not be loaded: ${details}`);
      }
      setLoading(false);
      return;
    }
    setReports((reportsResult.data ?? []) as ProductionSheet[]);
    setOptions((optionsResult.data ?? []) as ProductionOption[]);
    if (partiesResult.error || productsResult.error) {
      const details = [partiesResult.error, productsResult.error]
        .filter(Boolean)
        .map((item) => item?.message)
        .join("; ");
      setError(`Party/product lists could not be loaded: ${details}`);
    } else {
      setParties((partiesResult.data ?? []) as ProductionParty[]);
      setProducts((productsResult.data ?? []) as ProductionProduct[]);
    }
    setLoading(false);
  }, []);

  const loadData = async () => {
    applyFetchedData(...await fetchData());
  };

  useEffect(() => {
    let active = true;
    void fetchData().then((result) => {
      if (active) applyFetchedData(...result);
    }).catch((fetchError: unknown) => {
      if (!active) return;
      setError(`Production sheets could not be loaded: ${fetchError instanceof Error ? fetchError.message : String(fetchError)}`);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [applyFetchedData, fetchData]);

  useEffect(() => {
    if (!viewingReport) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setViewingReport(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [viewingReport]);

  const clearForm = () => {
    fillingPOLookupSequence.current += 1;
    setEditingId(null);
    setReportDate(today());
    setFillingPODate("");
    setFillingPOCount(null);
    setLoadingFillingPOs(false);
    setRoomName("");
    setPackingIncharge("");
    setProductionIncharge("");
    setDailyTarget("");
    setRows([emptyRow()]);
    setMasterEntry(null);
  };

  const updateRow = (index: number, update: Partial<ProductionRow>) => {
    setRows((current) => current.map((row, rowIndex) =>
      rowIndex === index ? { ...row, ...update } : row,
    ));
  };

  const saveMasterEntry = async () => {
    if (!masterEntry || savingMasterEntry) return;
    const name = masterEntry.name.trim();
    if (!name) {
      setError(`Enter a ${masterEntry.type} name first.`);
      return;
    }

    setError(null);
    setSavingMasterEntry(true);
    try {
      if (masterEntry.type === "room") {
        const existingRoom = options.find((option) =>
          option.option_type === "room" &&
          option.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase()
        );
        if (existingRoom) {
          updateRow(masterEntry.rowIndex, {
            room_name: existingRoom.name,
            incharge_name: existingRoom.assigned_incharge || "",
          });
          setNotice(`Existing room "${existingRoom.name}" selected.`);
        } else {
          const { data, error: insertError } = await supabase
            .from("production_sheet_options")
            .insert({ option_type: "room", name })
            .select("*")
            .single();
          if (insertError) throw insertError;
          if (!data) throw new Error("The new room was not returned by the database.");
          const roomOption = data as ProductionOption;
          setOptions((current) => [...current, roomOption].sort((first, second) =>
            first.name.localeCompare(second.name)
          ));
          updateRow(masterEntry.rowIndex, {
            room_name: roomOption.name,
            incharge_name: roomOption.assigned_incharge || "",
          });
          setNotice(`Room "${roomOption.name}" added and selected.`);
        }
      } else if (masterEntry.type === "party") {
        const existingParty = parties.find((party) =>
          party.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase()
        );
        if (existingParty) {
          updateRow(masterEntry.rowIndex, {
            party_id: existingParty.id,
            party_name: existingParty.name,
            product_id: "",
            product_name: "",
            filling_request_id: undefined,
            requested_pcs: undefined,
            remaining_pcs: undefined,
          });
          setNotice(`Existing party "${existingParty.name}" selected.`);
        } else {
          const { data, error: insertError } = await supabase
            .from("parties")
            .insert({ name, code: `CODE-${Date.now()}` })
            .select("id, name")
            .single();
          if (insertError) throw insertError;
          if (!data) throw new Error("The new party was not returned by the database.");
          const party = data as ProductionParty;
          setParties((current) => [...current, party].sort((first, second) =>
            first.name.localeCompare(second.name)
          ));
          updateRow(masterEntry.rowIndex, {
            party_id: party.id,
            party_name: party.name,
            product_id: "",
            product_name: "",
            filling_request_id: undefined,
            requested_pcs: undefined,
            remaining_pcs: undefined,
          });
          setNotice(`Party "${party.name}" added and selected.`);
        }
      } else {
        const row = rows[masterEntry.rowIndex];
        const party = parties.find((option) => option.id === row?.party_id);
        if (!party) throw new Error("Select a party before adding a product.");
        const existingProduct = products.find((product) =>
          product.party_id === party.id &&
          product.product_name.trim().toLocaleLowerCase() === name.toLocaleLowerCase()
        );
        if (existingProduct) {
          updateRow(masterEntry.rowIndex, {
            product_id: existingProduct.id,
            product_name: existingProduct.product_name,
            filling_request_id: undefined,
            requested_pcs: undefined,
            remaining_pcs: undefined,
          });
          setNotice(`Existing product "${existingProduct.product_name}" selected.`);
        } else {
          const { data, error: insertError } = await supabase
            .from("products")
            .insert({ product_name: name, party_id: party.id })
            .select("id, party_id, product_name")
            .single();
          if (insertError) throw insertError;
          if (!data) throw new Error("The new product was not returned by the database.");
          const product = data as ProductionProduct;
          setProducts((current) => [...current, product].sort((first, second) =>
            first.product_name.localeCompare(second.product_name)
          ));
          updateRow(masterEntry.rowIndex, {
            product_id: product.id,
            product_name: product.product_name,
            filling_request_id: undefined,
            requested_pcs: undefined,
            remaining_pcs: undefined,
          });
          setNotice(`Product "${product.product_name}" added and selected.`);
        }
      }
      setMasterEntry(null);
    } catch (saveError: unknown) {
      setError(
        `${masterEntry.type === "room" ? "Room" : masterEntry.type === "party" ? "Party" : "Product"} could not be added: ${
          saveError instanceof Error ? saveError.message : String(saveError)
        }`,
      );
    } finally {
      setSavingMasterEntry(false);
    }
  };

  const updateProductionIncharge = (incharge: string) => {
    setProductionIncharge(incharge);
    setRows((current) => current.map((row) =>
      row.room_number == null && !row.room_name
        ? { ...row, incharge_name: incharge }
        : row,
    ));
  };

  const getRoomIncharge = (roomNumber: number | null) => {
    if (roomNumber == null) return "";
    const roomNames = new Set([
      `room${roomNumber}`,
      String(roomNumber),
    ]);
    return options.find((option) =>
      option.option_type === "room" &&
      roomNames.has(normalizeRoomOptionName(option.name)),
    )?.assigned_incharge ?? "";
  };

  const handleRoomChange = (room: string) => {
    setRoomName(room);
    const assignedIncharge = options.find((option) =>
      option.option_type === "room" &&
      option.name.trim().toLocaleLowerCase() === room.trim().toLocaleLowerCase(),
    )?.assigned_incharge ?? "";
    setProductionIncharge(assignedIncharge);
    setRows((current) => current.map((row) =>
      row.room_number == null && !row.room_name
        ? { ...row, incharge_name: assignedIncharge }
        : row,
    ));
  };

  const loadFillingPOsForDate = async (date: string) => {
    const lookupSequence = ++fillingPOLookupSequence.current;
    setFillingPODate(date);
    setFillingPOCount(null);
    if (!date) {
      setRows([{ ...emptyRow(), incharge_name: productionIncharge }]);
      setLoadingFillingPOs(false);
      return;
    }

    setLoadingFillingPOs(true);
    setError(null);
    try {
      const { data, error: fillingPOError } = await supabase
        .from("filling_requests")
        .select("id, party_id, product_id, room_number, party_name, product_name, pcs_requested, batch_no, retail_price, mfg_date, exp_date, pack_size, pack_unit, master_carton_count, master_carton_pcs")
        .eq("required_date", date)
        .order("created_at", { ascending: true });

      if (fillingPOError) throw fillingPOError;
      if (lookupSequence !== fillingPOLookupSequence.current) return;

      const fillingPOs = (data ?? []) as FillingPurchaseOrder[];
      setRows(fillingPOs.length > 0
        ? fillingPOs.map((order) => ({
          ...emptyRow(),
          filling_request_id: order.id,
          requested_pcs: order.pcs_requested,
          incharge_name: getRoomIncharge(order.room_number) || (order.room_number == null ? productionIncharge : ""),
          room_number: order.room_number,
          party_id: order.party_id,
          party_name: order.party_name,
          product_id: order.product_id,
          product_name: [
            order.product_name,
            order.pack_size ? `${order.pack_size} ${order.pack_unit || "ML"}` : "",
          ].filter(Boolean).join(" "),
          batch_no: order.batch_no ?? "",
          retail_price: order.retail_price == null ? "" : String(order.retail_price),
          mfg_date: order.mfg_date ?? "",
          exp_date: order.exp_date ?? "",
          carton_no: order.master_carton_count == null ? "" : String(order.master_carton_count),
          pcs_per_carton: order.master_carton_pcs == null ? "" : String(order.master_carton_pcs),
        }))
        : [{ ...emptyRow(), incharge_name: productionIncharge }]);
      setFillingPOCount(fillingPOs.length);
    } catch (fillingPOError) {
      if (lookupSequence === fillingPOLookupSequence.current) {
        setError(`Filling POs for ${date} could not be loaded: ${fillingPOError instanceof Error ? fillingPOError.message : String(fillingPOError)}`);
      }
    } finally {
      if (lookupSequence === fillingPOLookupSequence.current) setLoadingFillingPOs(false);
    }
  };

  const editReport = (report: ProductionSheet) => {
    setEditingId(report.id);
    setReportDate(report.report_date);
    setRoomName(report.room_name);
    setPackingIncharge(report.packing_incharge);
    setProductionIncharge(report.production_incharge);
    setDailyTarget(String(report.daily_target ?? ""));
    setRows(report.rows.length ? report.rows : [emptyRow()]);
    setNotice(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const saveReport = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    const savedProductionByRequest = new Map<string, number>();
    const rowsWithRemaining = rows.map((row) => {
      if (!row.filling_request_id || row.requested_pcs == null) return row;
      const previouslyProduced = savedProductionByRequest.has(row.filling_request_id)
        ? savedProductionByRequest.get(row.filling_request_id) ?? 0
        : savedProductionForRequest(row.filling_request_id);
      const producedIncludingRow = previouslyProduced + rowTotal(row);
      savedProductionByRequest.set(row.filling_request_id, producedIncludingRow);
      return { ...row, remaining_pcs: Math.max(0, row.requested_pcs - producedIncludingRow) };
    });
    const payload = {
      report_date: reportDate,
      room_name: roomName.trim(),
      packing_incharge: packingIncharge.trim(),
      production_incharge: productionIncharge.trim(),
      daily_target: numericValue(dailyTarget),
      rows: rowsWithRemaining,
      updated_at: new Date().toISOString(),
    };
    const result = editingId
      ? await supabase.from("production_data_sheets").update(payload).eq("id", editingId)
      : await supabase.from("production_data_sheets").insert(payload);

    if (result.error) {
      setError(`Report could not be saved: ${result.error.message}`);
      setSaving(false);
      return;
    }
    setNotice(editingId ? "Production sheet updated." : "Production sheet saved.");
    clearForm();
    await loadData();
    setSaving(false);
  };

  const deleteReport = async (report: ProductionSheet) => {
    if (!window.confirm(`Delete the production sheet for ${report.room_name} on ${report.report_date}?`)) return;
    setError(null);
    const { error: deleteError } = await supabase
      .from("production_data_sheets")
      .delete()
      .eq("id", report.id);
    if (deleteError) {
      setError(`Report could not be deleted: ${deleteError.message}`);
      return;
    }
    if (editingId === report.id) clearForm();
    setNotice("Production sheet deleted.");
    await loadData();
  };

  const addOption = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = newOptionName.trim();
    if (!name) return;
    setError(null);
    const { error: insertError } = await supabase
      .from("production_sheet_options")
      .insert({ option_type: newOptionType, name });
    if (insertError) {
      setError(`Option could not be added: ${insertError.message}`);
      return;
    }
    setNewOptionName("");
    setNotice(`${optionLabel[newOptionType]} added.`);
    await loadData();
  };

  const deleteOption = async (option: ProductionOption) => {
    if (!window.confirm(`Remove ${option.name} from the options list? Existing reports will be kept.`)) return;
    if (option.option_type === "incharge") {
      const { error: mappingError } = await supabase
        .from("production_sheet_options")
        .update({ assigned_incharge: null })
        .eq("option_type", "room")
        .eq("assigned_incharge", option.name);
      if (mappingError) {
        setError(`Room assignments could not be updated: ${mappingError.message}`);
        return;
      }
    }
    const { error: deleteError } = await supabase
      .from("production_sheet_options")
      .delete()
      .eq("id", option.id);
    if (deleteError) {
      setError(`Option could not be removed: ${deleteError.message}`);
      return;
    }
    await loadData();
  };

  const saveRoomIncharge = async (roomOption: ProductionOption, incharge: string) => {
    setError(null);
    const { error: updateError } = await supabase
      .from("production_sheet_options")
      .update({ assigned_incharge: incharge || null })
      .eq("id", roomOption.id)
      .eq("option_type", "room");
    if (updateError) {
      setError(`Filling incharge for ${roomOption.name} could not be saved: ${updateError.message}`);
      return;
    }

    setOptions((current) => current.map((option) =>
      option.id === roomOption.id
        ? { ...option, assigned_incharge: incharge || null }
        : option,
    ));
    if (roomName.trim().toLocaleLowerCase() === roomOption.name.trim().toLocaleLowerCase()) {
      setProductionIncharge(incharge);
    }
    const normalizedRoomName = normalizeRoomOptionName(roomOption.name);
    const assignedRoomNumber = normalizedRoomName.match(/^room([1-6])$/)?.[1]
      ?? (/^[1-6]$/.test(normalizedRoomName) ? normalizedRoomName : null);
    setRows((current) => current.map((row) => {
      const rowRoomName = productionRowRoomName(row, "").trim().toLocaleLowerCase();
      const matchesRoomName = rowRoomName === roomOption.name.trim().toLocaleLowerCase();
      const matchesRoomNumber = Boolean(
        assignedRoomNumber && row.room_number === Number(assignedRoomNumber)
      );
      return matchesRoomName || matchesRoomNumber
        ? { ...row, incharge_name: incharge }
        : row;
    }));
    setNotice(incharge
      ? `${incharge} assigned to ${roomOption.name}.`
      : `Filling incharge assignment removed from ${roomOption.name}.`);
  };

  const hourlyTotals = HOUR_SLOTS.map((hour) =>
    rows.reduce((total, row) => total + numericValue(row.hourly[hour] ?? ""), 0),
  );

  const createReportPdf = (report: ProductionSheet) => {
    const doc = new jsPDF({ orientation: "landscape", unit: "mm" });
    const total = reportTotal(report);
    const pageWidth = doc.internal.pageSize.getWidth();
    const hourlyHeaders = HOUR_SLOTS;
    const groupedRows = new Map<string, Array<{ row: ProductionRow; index: number }>>();
    (report.rows ?? []).forEach((row, index) => {
      const roomName = productionRowRoomName(row, report.room_name);
      const roomRows = groupedRows.get(roomName) ?? [];
      roomRows.push({ row, index });
      groupedRows.set(roomName, roomRows);
    });
    if (groupedRows.size === 0) groupedRows.set(report.room_name, []);
    const roomGroups = Array.from(groupedRows.entries()).sort(([first], [second]) =>
      first.localeCompare(second, undefined, { numeric: true, sensitivity: "base" })
    );
    const reportRoomsLabel = roomGroups.length === 1
      ? roomGroups[0][0]
      : `${roomGroups.length} rooms`;

    doc.setProperties({ title: reportTitle(report), subject: "Hourly production report" });
    doc.setFillColor(8, 145, 178);
    doc.rect(0, 0, pageWidth, 32, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text("HOURLY PRODUCTION REPORT", 14, 13);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(`${reportRoomsLabel}  |  ${report.report_date} (${formatDay(report.report_date)})`, 14, 21);
    doc.text(
      `Packing: ${report.packing_incharge}  |  Filling: ${report.production_incharge}  |  Target: ${Number(report.daily_target || 0).toLocaleString()} pcs  |  Total: ${total.toLocaleString()} pcs`,
      14,
      27,
    );
    let tableStartY = 37;
    const pageHeight = doc.internal.pageSize.getHeight();
    roomGroups.forEach(([roomName, roomRows]) => {
      if (tableStartY > pageHeight - 24) {
        doc.addPage();
        tableStartY = 14;
      }
      const roomTotal = roomRows.reduce((sum, item) => sum + rowTotal(item.row), 0);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(15, 23, 42);
      doc.text(
        `${roomName}  |  ${roomRows.length} product${roomRows.length === 1 ? "" : "s"}  |  ${roomTotal.toLocaleString()} pcs`,
        14,
        tableStartY,
      );
      autoTable(doc, {
        startY: tableStartY + 3,
        head: [[
          "#", "Incharge", "Room", "Party", "Product", "Batch", "Retail", "MFG", "EXP", "C/No",
          "P/Carton", "P/C weight", ...hourlyHeaders, "Total pcs", "PO qty", "Remaining pcs", "Cartons made",
        ]],
        body: roomRows.map(({ row, index }) => [
          index + 1,
          row.incharge_name || "-",
          productionRowRoomName(row, report.room_name),
          row.party_name || "-",
          row.product_name || "-",
          row.batch_no || "-",
          row.retail_price || "-",
          row.mfg_date || "-",
          row.exp_date || "-",
          row.carton_no || "-",
          row.pcs_per_carton || "-",
          row.pcs_weight || "-",
          ...HOUR_SLOTS.map((hour) => row.hourly?.[hour] || "-"),
          rowTotal(row).toLocaleString(),
          row.requested_pcs == null ? "-" : row.requested_pcs.toLocaleString(),
          row.remaining_pcs == null ? "-" : row.remaining_pcs.toLocaleString(),
          rowCartons(row) === null ? "-" : formatCartons(rowCartons(row) ?? 0),
        ]),
        theme: "grid",
        styles: { fontSize: 5.5, cellPadding: 1.2, overflow: "linebreak" },
        headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 5.5 },
        alternateRowStyles: { fillColor: [241, 245, 249] },
        columnStyles: { 0: { cellWidth: 6 }, 4: { cellWidth: 24 }, 5: { cellWidth: 15 } },
      });
      tableStartY =
        (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY
        ?? tableStartY + 20;
      tableStartY += 9;
    });

    const fileName = `production_report_${report.report_date}_${report.room_name}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    return { doc, fileName };
  };

  const downloadReportPdf = (report: ProductionSheet) => {
    const { doc, fileName } = createReportPdf(report);
    doc.save(`${fileName}.pdf`);
  };

  const shareReport = async (report: ProductionSheet) => {
    const text = reportShareText(report);
    const { doc, fileName } = createReportPdf(report);
    const file = new File([doc.output("blob")], `${fileName}.pdf`, { type: "application/pdf" });

    if (navigator.share) {
      try {
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ title: reportTitle(report), text, files: [file] });
        } else {
          await navigator.share({ title: reportTitle(report), text });
        }
      } catch (shareError) {
        if (shareError instanceof Error && shareError.name === "AbortError") return;
        setError(`Report could not be shared: ${shareError instanceof Error ? shareError.message : String(shareError)}`);
      }
      return;
    }

    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  };

  return (
    <main className="production-sheet-page min-h-screen bg-[#0b0f19] p-3 font-sans text-slate-100 sm:p-6">
      <div className="mx-auto max-w-[1700px] space-y-5">
        <header className="flex flex-col justify-between gap-4 border-b border-slate-800 pb-4 sm:flex-row sm:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-cyan-400">Production Records</p>
            <h1 className="mt-1 text-xl font-extrabold sm:text-2xl">Hourly Production Data Sheet</h1>
          </div>
          <nav className="flex flex-wrap gap-2">
            <Link href="/inventory-viewer" className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-bold hover:bg-slate-700">Inventory Viewer</Link>
            <button type="button" onClick={() => void loadData()} className="rounded-lg bg-cyan-700 px-3 py-2 text-xs font-bold hover:bg-cyan-600">Refresh</button>
          </nav>
        </header>

        {error && <p role="alert" className="rounded-lg border border-rose-700 bg-rose-950/50 p-3 text-sm text-rose-200">{error}</p>}
        {notice && <p role="status" className="rounded-lg border border-emerald-700 bg-emerald-950/50 p-3 text-sm text-emerald-200">{notice}</p>}

        <form onSubmit={saveReport} className="space-y-5 rounded-xl border border-slate-800 bg-[#121827] p-4 sm:p-6">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <h2 className="text-lg font-bold">{editingId ? "Edit production sheet" : "Create production sheet"}</h2>
            {editingId && <button type="button" onClick={clearForm} className="self-start text-xs font-bold text-slate-300 underline">Cancel edit</button>}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <label className="text-xs font-semibold text-slate-300">Date
              <input type="date" required value={reportDate} onChange={(event) => setReportDate(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-white" />
            </label>
            <label className="text-xs font-semibold text-slate-300">Filling PO date
              <input type="date" value={fillingPODate} onChange={(event) => void loadFillingPOsForDate(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-white" />
            </label>
            <label className="text-xs font-semibold text-slate-300">Day
              <input readOnly value={formatDay(reportDate)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-sm text-slate-300" />
            </label>
            <label className="text-xs font-semibold text-slate-300">Room / floor
              <input list="production-rooms" required value={roomName} onChange={(event) => handleRoomChange(event.target.value)} placeholder="Packing Ground Floor" className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-white" />
              <datalist id="production-rooms">{options.filter((option) => option.option_type === "room").map((option) => <option key={option.id} value={option.name} />)}</datalist>
            </label>
            <label className="text-xs font-semibold text-slate-300">Packing incharge
              <input list="production-incharges" required value={packingIncharge} onChange={(event) => setPackingIncharge(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-white" />
            </label>
            <label className="text-xs font-semibold text-slate-300">Filling incharge
              <input list="production-incharges" required value={productionIncharge} onChange={(event) => {
                const incharge = event.target.value;
                updateProductionIncharge(incharge);
              }} className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-white" />
            </label>
            <datalist id="production-incharges">{options.filter((option) => option.option_type === "incharge").map((option) => <option key={option.id} value={option.name} />)}</datalist>
            <label className="text-xs font-semibold text-slate-300">Daily target (pcs)
              <input type="number" min="0" value={dailyTarget} onChange={(event) => setDailyTarget(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-white" />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold">Product rows</h3>
              <p className="text-xs text-slate-400">
                {loadingFillingPOs
                  ? `Loading Filling POs for ${fillingPODate}…`
                  : fillingPOCount !== null
                    ? `${fillingPOCount} Filling PO${fillingPOCount === 1 ? "" : "s"} loaded for ${fillingPODate}.`
                    : "Choose a Filling PO date to load each request as its own product row. For manual rows, select a party first to see its products."} Room-specific filling incharges are filled from the room assignments below. Hourly cells accept quantities or notes such as STICKER / -; numeric values are totaled. Cartons made = total pcs ÷ pcs per carton.
              </p>
            </div>
            <button type="button" onClick={() => setRows((current) => [...current, { ...emptyRow(), incharge_name: productionIncharge }])} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold hover:bg-emerald-600">+ Add product row</button>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-700">
            <table className="min-w-[1900px] border-collapse text-left text-xs">
              <thead className="bg-slate-800 text-slate-200">
                <tr>
                  <th className="p-2">#</th><th className="p-2">Filling incharge</th><th className="p-2">Room</th><th className="p-2">Party</th><th className="p-2">Product name & size</th><th className="p-2">Batch no</th><th className="p-2">Retail price</th><th className="p-2">MFG</th><th className="p-2">EXP</th><th className="p-2">C/No</th><th className="p-2">P/Carton</th><th className="p-2">P/C weight</th>
                  {HOUR_SLOTS.map((hour) => <th key={hour} className="min-w-20 p-2 text-center">{`${Number(hour.slice(0, 2)) % 12 || 12}:00 ${Number(hour.slice(0, 2)) < 12 ? "AM" : "PM"}`}</th>)}
                  <th className="p-2 text-right">Total pcs</th><th className="p-2 text-right">PO qty</th><th className="p-2 text-right">Remaining pcs</th><th className="p-2 text-right">Cartons made</th><th className="p-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const partyForRow = parties.find((party) => party.id === row.party_id)
                    ?? parties.find((party) =>
                      party.name.trim().toLowerCase() === row.party_name?.trim().toLowerCase(),
                    );
                  const rowPartyId = partyForRow?.id ?? "";
                  const rowPartyValue = rowPartyId || (row.party_name ? `legacy-party:${index}` : "");
                  const rowProducts = products.filter((product) => product.party_id === rowPartyId);
                  const productForRow = rowProducts.find((product) => product.id === row.product_id)
                    ?? rowProducts.find((product) =>
                      product.product_name.trim().toLowerCase() === row.product_name.trim().toLowerCase(),
                    )
                    ?? rowProducts
                      .filter((product) => row.product_name.trim().toLowerCase().startsWith(`${product.product_name.trim().toLowerCase()} `))
                      .sort((first, second) => second.product_name.length - first.product_name.length)[0];
                  const rowProductId = productForRow?.id ?? "";
                  const rowProductValue = rowProductId || (row.product_name ? `legacy-product:${index}` : "");
                  const rowRoomValue = productionRowRoomName(row, "");
                  const roomOptions = options.filter((option) => option.option_type === "room");
                  const rowRoomIsListed = roomOptions.some((option) =>
                    option.name.trim().toLocaleLowerCase() === rowRoomValue.toLocaleLowerCase()
                  );

                  return (
                    <tr key={index} className="border-t border-slate-800 align-top">
                    <td className="p-2 text-slate-400">{index + 1}</td>
                    <td className="p-1">
                      <select
                        aria-label={`Row ${index + 1} filling incharge`}
                        value={row.incharge_name}
                        onChange={(event) => updateRow(index, { incharge_name: event.target.value })}
                        className="w-32 rounded border border-slate-700 bg-[#0b0f19] p-2"
                      >
                        <option value="">-- Select --</option>
                        {options.filter((option) => option.option_type === "incharge").map((option) => (
                          <option key={option.id} value={option.name}>{option.name}</option>
                        ))}
                      </select>
                    </td>
                    <td className="p-1">
                      <select
                        aria-label={`Row ${index + 1} room`}
                        value={rowRoomValue}
                        onChange={(event) => {
                          const roomOption = roomOptions.find((option) => option.name === event.target.value);
                          setMasterEntry(null);
                          updateRow(index, {
                            room_name: event.target.value || null,
                            incharge_name: event.target.value
                              ? roomOption?.assigned_incharge || ""
                              : productionIncharge,
                          });
                        }}
                        className="w-36 rounded border border-slate-700 bg-[#0b0f19] p-2"
                      >
                        <option value="">-- Select room --</option>
                        {!rowRoomIsListed && rowRoomValue && (
                          <option value={rowRoomValue}>{rowRoomValue}</option>
                        )}
                        {roomOptions.map((option) => (
                          <option key={option.id} value={option.name}>{option.name}</option>
                        ))}
                      </select>
                      {masterEntry?.rowIndex === index && masterEntry.type === "room" ? (
                        <div className="mt-1 flex w-40 flex-col gap-1">
                          <input
                            autoFocus
                            aria-label={`New room name for row ${index + 1}`}
                            value={masterEntry.name}
                            onChange={(event) =>
                              setMasterEntry({ ...masterEntry, name: event.target.value })
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void saveMasterEntry();
                              }
                            }}
                            placeholder="New room name"
                            className="w-full rounded border border-slate-700 bg-[#0b0f19] p-2"
                          />
                          <div className="flex gap-1">
                            <button
                              type="button"
                              disabled={savingMasterEntry}
                              onClick={() => void saveMasterEntry()}
                              className="rounded bg-emerald-700 px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50"
                            >
                              {savingMasterEntry ? "Saving..." : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setMasterEntry(null)}
                              className="rounded border border-slate-600 px-2 py-1 text-[10px] font-bold"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setMasterEntry({ type: "room", rowIndex: index, name: "" })}
                          className="mt-1 rounded border border-violet-700 px-2 py-1 text-[10px] font-bold text-violet-700"
                        >
                          + Add room
                        </button>
                      )}
                    </td>
                    <td className="p-1">
                      <select
                        required
                        aria-label={`Row ${index + 1} party`}
                        value={rowPartyValue}
                        onChange={(event) => {
                          const party = parties.find((option) => option.id === event.target.value);
                          setMasterEntry(null);
                          updateRow(index, {
                            party_id: party?.id ?? "",
                            party_name: party?.name ?? "",
                            product_id: "",
                            product_name: "",
                            filling_request_id: undefined,
                            requested_pcs: undefined,
                            remaining_pcs: undefined,
                          });
                        }}
                        className="w-32 rounded border border-slate-700 bg-[#0b0f19] p-2"
                      >
                        <option value="">-- Select party --</option>
                        {!partyForRow && rowPartyValue && <option value={rowPartyValue}>{row.party_name}</option>}
                        {parties.map((party) => (
                          <option key={party.id} value={party.id}>{party.name}</option>
                        ))}
                      </select>
                      {masterEntry?.rowIndex === index && masterEntry.type === "party" ? (
                        <div className="mt-1 flex w-40 flex-col gap-1">
                          <input
                            autoFocus
                            aria-label={`New party name for row ${index + 1}`}
                            value={masterEntry.name}
                            onChange={(event) =>
                              setMasterEntry({ ...masterEntry, name: event.target.value })
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void saveMasterEntry();
                              }
                            }}
                            placeholder="New party name"
                            className="w-full rounded border border-slate-700 bg-[#0b0f19] p-2"
                          />
                          <div className="flex gap-1">
                            <button
                              type="button"
                              disabled={savingMasterEntry}
                              onClick={() => void saveMasterEntry()}
                              className="rounded bg-emerald-700 px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50"
                            >
                              {savingMasterEntry ? "Saving..." : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setMasterEntry(null)}
                              className="rounded border border-slate-600 px-2 py-1 text-[10px] font-bold"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setMasterEntry({ type: "party", rowIndex: index, name: "" })}
                          className="mt-1 rounded border border-emerald-700 px-2 py-1 text-[10px] font-bold text-emerald-700"
                        >
                          + Add party
                        </button>
                      )}
                    </td>
                    <td className="p-1">
                      <select
                        required
                        aria-label={`Row ${index + 1} product`}
                        value={rowProductValue}
                        disabled={!rowPartyId}
                        onChange={(event) => {
                          const product = rowProducts.find((option) => option.id === event.target.value);
                          setMasterEntry(null);
                          updateRow(index, {
                            product_id: product?.id ?? "",
                            product_name: product?.product_name ?? "",
                            filling_request_id: undefined,
                            requested_pcs: undefined,
                            remaining_pcs: undefined,
                          });
                        }}
                        className="w-44 rounded border border-slate-700 bg-[#0b0f19] p-2 disabled:opacity-60"
                      >
                        <option value="">-- Select product --</option>
                        {!productForRow && rowProductValue && <option value={rowProductValue}>{row.product_name}</option>}
                        {rowProducts.map((product) => (
                          <option key={product.id} value={product.id}>
                            {product.id === rowProductId && row.product_name.trim().toLowerCase() !== product.product_name.trim().toLowerCase()
                              ? row.product_name
                              : product.product_name}
                          </option>
                        ))}
                      </select>
                      {masterEntry?.rowIndex === index && masterEntry.type === "product" ? (
                        <div className="mt-1 flex w-44 flex-col gap-1">
                          <input
                            autoFocus
                            aria-label={`New product name for row ${index + 1}`}
                            value={masterEntry.name}
                            onChange={(event) =>
                              setMasterEntry({ ...masterEntry, name: event.target.value })
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void saveMasterEntry();
                              }
                            }}
                            placeholder="New product name"
                            className="w-full rounded border border-slate-700 bg-[#0b0f19] p-2"
                          />
                          <div className="flex gap-1">
                            <button
                              type="button"
                              disabled={savingMasterEntry}
                              onClick={() => void saveMasterEntry()}
                              className="rounded bg-emerald-700 px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50"
                            >
                              {savingMasterEntry ? "Saving..." : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setMasterEntry(null)}
                              className="rounded border border-slate-600 px-2 py-1 text-[10px] font-bold"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={!rowPartyId}
                          onClick={() => setMasterEntry({ type: "product", rowIndex: index, name: "" })}
                          className="mt-1 rounded border border-cyan-700 px-2 py-1 text-[10px] font-bold text-cyan-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          + Add product
                        </button>
                      )}
                    </td>
                    <td className="p-1"><input value={row.batch_no} onChange={(event) => updateRow(index, { batch_no: event.target.value })} className="w-24 rounded border border-slate-700 bg-[#0b0f19] p-2" /></td>
                    <td className="p-1"><input value={row.retail_price} onChange={(event) => updateRow(index, { retail_price: event.target.value })} className="w-24 rounded border border-slate-700 bg-[#0b0f19] p-2" /></td>
                    <td className="p-1"><input type="date" value={row.mfg_date} onChange={(event) => updateRow(index, { mfg_date: event.target.value })} className="w-32 rounded border border-slate-700 bg-[#0b0f19] p-2" /></td>
                    <td className="p-1"><input type="date" value={row.exp_date} onChange={(event) => updateRow(index, { exp_date: event.target.value })} className="w-32 rounded border border-slate-700 bg-[#0b0f19] p-2" /></td>
                    <td className="p-1"><input value={row.carton_no} onChange={(event) => updateRow(index, { carton_no: event.target.value })} className="w-20 rounded border border-slate-700 bg-[#0b0f19] p-2" /></td>
                    <td className="p-1"><input type="number" min="0" value={row.pcs_per_carton} onChange={(event) => updateRow(index, { pcs_per_carton: event.target.value })} className="w-20 rounded border border-slate-700 bg-[#0b0f19] p-2" /></td>
                    <td className="p-1"><input value={row.pcs_weight} onChange={(event) => updateRow(index, { pcs_weight: event.target.value })} className="w-20 rounded border border-slate-700 bg-[#0b0f19] p-2" /></td>
                    {HOUR_SLOTS.map((hour) => (
                      <td key={hour} className="p-1">
                        <input aria-label={`Row ${index + 1} ${hour}`} value={row.hourly[hour] ?? ""} onChange={(event) => updateRow(index, { hourly: { ...row.hourly, [hour]: event.target.value } })} className="w-20 rounded border border-slate-700 bg-[#0b0f19] p-2 text-right" />
                      </td>
                    ))}
                    <td className="p-2 text-right font-bold text-amber-300">{rowTotal(row).toLocaleString()}</td>
                    <td className="p-2 text-right">{row.requested_pcs == null ? "—" : row.requested_pcs.toLocaleString()}</td>
                    <td className="p-2 text-right font-bold text-cyan-300">{getRemainingForRow(row, index)?.toLocaleString() ?? "—"}</td>
                    <td className="p-2 text-right font-bold text-cyan-300">{rowCartons(row) === null ? "—" : formatCartons(rowCartons(row) ?? 0)}</td>
                    <td className="p-1"><button type="button" disabled={rows.length === 1} onClick={() => setRows((current) => current.filter((_, rowIndex) => rowIndex !== index))} className="rounded border border-rose-800 px-2 py-2 text-rose-300 disabled:opacity-40">Remove</button></td>
                    </tr>
                  );
                })}
                <tr className="border-t border-slate-600 bg-blue-950/70 font-bold">
                  <td colSpan={12} className="p-2 text-right">HOURLY TOTAL</td>
                  {hourlyTotals.map((total, index) => <td key={HOUR_SLOTS[index]} className="p-2 text-right">{total.toLocaleString()}</td>)}
                  <td className="p-2 text-right text-amber-300">{totalProduction.toLocaleString()}</td>
                  <td colSpan={2} /><td className="p-2 text-right text-cyan-300">{formatCartons(rows.reduce((total, row) => total + (rowCartons(row) ?? 0), 0))}</td><td />
                </tr>
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 bg-slate-900/60 p-3">
            <p className="font-bold">Total production: <span className="text-amber-300">{totalProduction.toLocaleString()} pcs</span>
              {numericValue(dailyTarget) > 0 && <span className="ml-3 text-slate-300">Target: {numericValue(dailyTarget).toLocaleString()} pcs · {((totalProduction / numericValue(dailyTarget)) * 100).toFixed(2)}%</span>}
            </p>
            <button type="submit" disabled={saving} className="rounded-lg bg-cyan-700 px-5 py-2.5 text-sm font-bold hover:bg-cyan-600 disabled:opacity-50">{saving ? "Saving..." : editingId ? "Update sheet" : "Save sheet"}</button>
          </div>
        </form>

        <section className="space-y-4 rounded-xl border border-slate-800 bg-[#121827] p-4 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">Production performance</h2>
              <p className="text-xs text-slate-400">
                Compare production with targets over the last {trendCount} {trendPeriod === "daily" ? "days" : trendPeriod === "weekly" ? "weeks" : "months"}.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <label className="text-xs font-semibold text-slate-300">
                Report period
                <select
                  value={trendPeriod}
                  onChange={(event) => setTrendPeriod(event.target.value as TrendPeriod)}
                  className="mt-1 block min-w-32 rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-slate-200"
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-300">
                Show last {trendPeriod === "daily" ? "days" : trendPeriod === "weekly" ? "weeks" : "months"}
                <input
                  type="number"
                  min="1"
                  max="366"
                  step="1"
                  value={trendCountInput}
                  onChange={(event) => setTrendCounts((current) => ({
                    ...current,
                    [trendPeriod]: event.target.value,
                  }))}
                  aria-invalid={!trendCountIsValid}
                  className="mt-1 block w-28 rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-slate-200"
                />
              </label>
            </div>
          </div>
          {!trendCountIsValid && (
            <p role="status" className="text-xs font-semibold text-rose-700">
              Enter a whole number from 1 to 366.
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-700 bg-white/70 p-3">
              <p className="text-xs text-slate-500">Total produced</p>
              <p className="mt-1 text-xl font-extrabold text-cyan-800">
                {productionTrendSummary.production.toLocaleString()} pcs
              </p>
            </div>
            <div className="rounded-lg border border-slate-700 bg-white/70 p-3">
              <p className="text-xs text-slate-500">Total target</p>
              <p className="mt-1 text-xl font-extrabold text-slate-700">
                {productionTrendSummary.target > 0
                  ? `${productionTrendSummary.target.toLocaleString()} pcs`
                  : "Not set"}
              </p>
            </div>
            <div className="rounded-lg border border-slate-700 bg-white/70 p-3">
              <p className="text-xs text-slate-500">Compared with target</p>
              {productionTrendVariance === null ? (
                <p className="mt-1 text-sm font-bold text-slate-600">Set daily targets to compare</p>
              ) : (
                <p className={`mt-1 text-xl font-extrabold ${
                  productionTrendVariance > 0
                    ? "text-emerald-700"
                    : productionTrendVariance < 0
                      ? "text-rose-700"
                      : "text-slate-700"
                }`}>
                  {productionTrendVariance > 0
                    ? `Above by ${productionTrendVariance.toLocaleString()} pcs`
                    : productionTrendVariance < 0
                      ? `Below by ${Math.abs(productionTrendVariance).toLocaleString()} pcs`
                      : "On target"}
                </p>
              )}
              {productionTrendSummary.targetReportCount > 0 && (
                <p className="mt-1 text-[10px] text-slate-500">
                  Compared across {productionTrendSummary.targetReportCount} sheet{productionTrendSummary.targetReportCount === 1 ? "" : "s"} with a target
                </p>
              )}
            </div>
          </div>

          <div className="rounded-lg border border-slate-700 bg-slate-50 p-3">
            <div className="mb-3 flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-sm bg-cyan-700" /> Production
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-sm bg-slate-500" /> Target
              </span>
            </div>
            <div className="overflow-x-auto">
              <div
                className="flex items-end gap-2"
                style={{ minWidth: `${Math.max(680, productionTrend.length * 64)}px` }}
              >
                {productionTrend.map((point) => {
                  const variance = point.target > 0
                    ? point.productionWithTarget - point.target
                    : null;
                  const productionHeight = point.production > 0
                    ? `${Math.max(2, (point.production / productionTrendMax) * 100)}%`
                    : "0%";
                  const targetHeight = point.target > 0
                    ? `${Math.max(2, (point.target / productionTrendMax) * 100)}%`
                    : "0%";

                  return (
                    <div key={point.key} className="flex min-w-0 flex-1 flex-col items-center text-center">
                      <span className="mb-1 text-[10px] text-slate-500">
                        {point.reportCount ? `${point.reportCount} sheet${point.reportCount === 1 ? "" : "s"}` : "No data"}
                      </span>
                      <div className="flex h-40 w-full items-end justify-center gap-1 border-b border-slate-300">
                        <div
                          aria-label={`Production ${point.production.toLocaleString()} pcs`}
                          title={`Production: ${point.production.toLocaleString()} pcs`}
                          className="w-5 rounded-t bg-cyan-700"
                          style={{ height: productionHeight, minHeight: point.production > 0 ? 2 : 0 }}
                        />
                        <div
                          aria-label={`Target ${point.target.toLocaleString()} pcs`}
                          title={`Target: ${point.target.toLocaleString()} pcs`}
                          className="w-5 rounded-t bg-slate-500"
                          style={{ height: targetHeight, minHeight: point.target > 0 ? 2 : 0 }}
                        />
                      </div>
                      <span className="mt-1 text-[10px] font-semibold text-slate-700">{point.label}</span>
                      <span className="text-[10px] text-slate-500">
                        P {formatTrendValue(point.production)} · T {formatTrendValue(point.target)}
                      </span>
                      <span className={`min-h-4 text-[10px] font-semibold ${
                        variance === null
                          ? "text-slate-500"
                          : variance > 0
                            ? "text-emerald-700"
                            : variance < 0
                              ? "text-rose-700"
                              : "text-slate-600"
                      }`}>
                        {variance === null
                          ? "No target"
                          : variance > 0
                            ? `+${formatTrendValue(variance)}`
                            : variance < 0
                              ? `-${formatTrendValue(Math.abs(variance))}`
                              : "On target"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            <p className="mt-3 text-[10px] text-slate-500">
              Above/below comparison uses only sheets where a daily target was entered. Weeks start on Monday.
            </p>
          </div>
        </section>

        {fillingPOBalances.length > 0 && (
          <section className="space-y-3 rounded-xl border border-cyan-900 bg-cyan-950/20 p-4 sm:p-6">
            <div>
              <h2 className="text-lg font-bold">Filling PO quantity balance</h2>
              <p className="text-xs text-slate-400">Remaining = requested PO quantity minus saved production and quantities entered above.</p>
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-700">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="bg-slate-800 text-xs uppercase text-slate-300">
                  <tr><th className="p-2">Party</th><th className="p-2">Product</th><th className="p-2 text-right">PO qty</th><th className="p-2 text-right">Produced pcs</th><th className="p-2 text-right">Remaining pcs</th></tr>
                </thead>
                <tbody>
                  {fillingPOBalances.map((balance) => (
                    <tr key={balance.requestId} className="border-t border-slate-800">
                      <td className="p-2">{balance.partyName}</td>
                      <td className="p-2">{balance.productName}</td>
                      <td className="p-2 text-right">{balance.requestedPcs.toLocaleString()}</td>
                      <td className="p-2 text-right">{balance.producedPcs.toLocaleString()}</td>
                      <td className="p-2 text-right font-bold text-cyan-300">{balance.remainingPcs.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="space-y-3 rounded-xl border border-slate-800 bg-[#121827] p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-lg font-bold">Saved production records</h2><p className="text-xs text-slate-400">Admin and Inventory Viewer can open, edit, or delete saved sheets.</p></div>
            <span className="rounded-full bg-slate-800 px-3 py-1 text-xs text-slate-300">{reports.length} reports</span>
          </div>
          {loading ? <p className="text-sm text-slate-400">Loading production records...</p> : reports.length === 0 ? <p className="text-sm text-slate-400">No production sheets saved yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="text-xs uppercase text-slate-400"><tr><th className="p-2">Date</th><th className="p-2">Day</th><th className="p-2">Room / floor</th><th className="p-2">Packing incharge</th><th className="p-2">Filling incharge</th><th className="p-2 text-right">Total pcs</th><th className="p-2">Actions</th></tr></thead>
                <tbody>{reports.map((report) => {
                  const total = reportTotal(report);
                  return <tr key={report.id} className="border-t border-slate-800"><td className="p-2">{report.report_date}</td><td className="p-2">{formatDay(report.report_date)}</td><td className="p-2">{report.room_name}</td><td className="p-2">{report.packing_incharge}</td><td className="p-2">{report.production_incharge}</td><td className="p-2 text-right font-bold text-amber-300">{total.toLocaleString()}</td><td className="whitespace-nowrap p-2"><button type="button" onClick={() => setViewingReport(report)} className="mr-2 inline-flex items-center gap-1 rounded bg-slate-700 px-3 py-1.5 text-xs font-bold hover:bg-slate-600"><Eye size={14} />View</button><button type="button" onClick={() => void shareReport(report)} className="mr-2 inline-flex items-center gap-1 rounded bg-emerald-800 px-3 py-1.5 text-xs font-bold hover:bg-emerald-700"><Share2 size={14} />Share</button><button type="button" onClick={() => editReport(report)} className="mr-2 rounded bg-cyan-800 px-3 py-1.5 text-xs font-bold">Edit</button><button type="button" onClick={() => void deleteReport(report)} className="rounded bg-rose-900 px-3 py-1.5 text-xs font-bold">Delete</button></td></tr>;
                })}</tbody>
              </table>
            </div>
          )}
        </section>

        {viewingReport && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm sm:p-6"
            onClick={(event) => {
              if (event.target === event.currentTarget) setViewingReport(null);
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="production-report-title"
              className="max-h-[92vh] w-full max-w-6xl overflow-y-auto rounded-2xl border border-slate-300 bg-white text-slate-900 shadow-2xl shadow-black/50"
            >
              <div className="bg-gradient-to-r from-cyan-100 via-slate-100 to-indigo-100 p-5 sm:p-7">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-800">Production report</p>
                    <h2 id="production-report-title" className="mt-2 text-2xl font-extrabold text-slate-900 sm:text-3xl">{viewingReport.room_name}</h2>
                    <p className="mt-1 text-sm text-slate-600">{viewingReport.report_date} · {formatDay(viewingReport.report_date)}</p>
                  </div>
                  <button type="button" onClick={() => setViewingReport(null)} aria-label="Close report preview" className="rounded-full border border-slate-300 p-2 text-slate-700 transition hover:bg-slate-200 hover:text-slate-900">
                    <X size={18} />
                  </button>
                </div>
                <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
                  <div className="rounded-xl border border-slate-300 bg-white/70 p-3"><p className="text-xs text-slate-600">Total production</p><p className="mt-1 text-xl font-extrabold text-amber-700">{reportTotal(viewingReport).toLocaleString()} <span className="text-xs font-semibold">pcs</span></p></div>
                  <div className="rounded-xl border border-slate-300 bg-white/70 p-3"><p className="text-xs text-slate-600">Cartons (equivalent)</p><p className="mt-1 text-xl font-extrabold text-cyan-700">{formatCartons(reportCartons(viewingReport))}</p></div>
                  <div className="rounded-xl border border-slate-300 bg-white/70 p-3"><p className="text-xs text-slate-600">Daily target</p><p className="mt-1 text-xl font-extrabold text-slate-900">{Number(viewingReport.daily_target || 0).toLocaleString()} <span className="text-xs font-semibold">pcs</span></p></div>
                  <div className="rounded-xl border border-slate-300 bg-white/70 p-3"><p className="text-xs text-slate-600">Packing incharge</p><p className="mt-1 truncate font-bold text-slate-900">{viewingReport.packing_incharge}</p></div>
                  <div className="rounded-xl border border-slate-300 bg-white/70 p-3"><p className="text-xs text-slate-600">Filling incharge</p><p className="mt-1 truncate font-bold text-slate-900">{viewingReport.production_incharge}</p></div>
                </div>
                <div className="mt-5 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void shareReport(viewingReport)} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-500"><Share2 size={16} />Share report</button>
                  <button type="button" onClick={() => downloadReportPdf(viewingReport)} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 transition hover:bg-slate-100"><Download size={16} />Download PDF</button>
                </div>
              </div>
              <div className="p-4 sm:p-6">
                <div className="mb-3 flex items-end justify-between gap-3">
                  <div><h3 className="font-bold text-slate-900">Product breakdown</h3><p className="text-xs text-slate-600">{viewingReport.rows?.length ?? 0} product rows · hourly quantities and notes</p></div>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-700">
                  <table className="w-full min-w-[1500px] border-collapse text-left text-xs">
                    <thead className="bg-slate-800 text-slate-300">
                      <tr>
                        <th className="p-2">#</th><th className="p-2">Incharge</th><th className="p-2">Room</th><th className="p-2">Party</th><th className="p-2">Product / size</th><th className="p-2">Batch</th><th className="p-2">Retail</th><th className="p-2">MFG</th><th className="p-2">EXP</th><th className="p-2">C/No</th><th className="p-2">P/Carton</th><th className="p-2">P/C weight</th>
                        {HOUR_SLOTS.map((hour) => <th key={hour} className="min-w-20 p-2 text-center">{hour}</th>)}
                        <th className="p-2 text-right">Total pcs</th><th className="p-2 text-right">PO qty</th><th className="p-2 text-right">Remaining pcs</th><th className="p-2 text-right">Cartons made</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(viewingReport.rows ?? []).map((row, index) => (
                        <tr key={`${row.product_name}-${index}`} className="border-t border-slate-800 text-slate-200">
                          <td className="p-2 text-slate-500">{index + 1}</td><td className="p-2">{row.incharge_name || "—"}</td><td className="p-2">{productionRowRoomName(row, viewingReport.room_name)}</td><td className="p-2">{row.party_name || "—"}</td><td className="p-2 font-semibold text-white">{row.product_name || "—"}</td><td className="p-2">{row.batch_no || "—"}</td><td className="p-2">{row.retail_price || "—"}</td><td className="p-2">{row.mfg_date || "—"}</td><td className="p-2">{row.exp_date || "—"}</td><td className="p-2">{row.carton_no || "—"}</td><td className="p-2">{row.pcs_per_carton || "—"}</td><td className="p-2">{row.pcs_weight || "—"}</td>
                          {HOUR_SLOTS.map((hour) => <td key={hour} className="p-2 text-center">{row.hourly?.[hour] || "—"}</td>)}
                          <td className="p-2 text-right font-bold text-amber-700">{rowTotal(row).toLocaleString()}</td><td className="p-2 text-right">{row.requested_pcs == null ? "—" : row.requested_pcs.toLocaleString()}</td><td className="p-2 text-right font-bold text-cyan-700">{row.remaining_pcs == null ? "—" : row.remaining_pcs.toLocaleString()}</td><td className="p-2 text-right font-bold text-cyan-700">{rowCartons(row) === null ? "—" : formatCartons(rowCartons(row) ?? 0)}</td>
                        </tr>
                      ))}
                      {(viewingReport.rows ?? []).length === 0 && <tr><td colSpan={12 + HOUR_SLOTS.length + 4} className="p-8 text-center text-slate-400">No product rows in this report.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          </div>
        )}

        <section className="space-y-3 rounded-xl border border-slate-800 bg-[#121827] p-4 sm:p-6">
          <h2 className="text-lg font-bold">Manage room and filling incharge options</h2>
          <p className="text-xs text-slate-400">Assign an incharge to each room; selecting that room fills the incharge name automatically. For Filling PO rows, use room names like Room 1 through Room 6 to match their room number.</p>
          <form onSubmit={addOption} className="flex flex-col gap-2 sm:flex-row">
            <select value={newOptionType} onChange={(event) => setNewOptionType(event.target.value as OptionType)} className="rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm">
              <option value="room">Room / floor</option><option value="incharge">Incharge</option>
            </select>
            <input required value={newOptionName} onChange={(event) => setNewOptionName(event.target.value)} placeholder="Enter a name" className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm" />
            <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold">Add option</button>
          </form>
          <div className="flex flex-wrap gap-2">
            {options.map((option) => <span key={option.id} className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs">{optionLabel[option.option_type]}: {option.name}<button type="button" onClick={() => void deleteOption(option)} aria-label={`Remove ${option.name}`} className="font-bold text-rose-300">×</button></span>)}
            {options.length === 0 && <p className="text-xs text-slate-500">No saved options yet. You can also type a room or incharge directly in the sheet.</p>}
          </div>
          <div className="space-y-2">
            {options.filter((option) => option.option_type === "room").map((roomOption) => (
              <label key={roomOption.id} className="flex flex-col gap-2 rounded-lg border border-slate-700 p-3 text-xs font-semibold text-slate-300 sm:flex-row sm:items-center sm:justify-between">
                <span>{roomOption.name} filling incharge</span>
                <select
                  aria-label={`${roomOption.name} filling incharge`}
                  value={roomOption.assigned_incharge ?? ""}
                  onChange={(event) => void saveRoomIncharge(roomOption, event.target.value)}
                  className="rounded-lg border border-slate-700 bg-[#0b0f19] p-2 text-sm text-white sm:min-w-64"
                >
                  <option value="">-- Select incharge --</option>
                  {options.filter((option) => option.option_type === "incharge").map((incharge) => (
                    <option key={incharge.id} value={incharge.name}>{incharge.name}</option>
                  ))}
                </select>
              </label>
            ))}
            {options.filter((option) => option.option_type === "room").length === 0 && (
              <p className="text-xs text-slate-500">Add room and incharge options above, then assign an incharge to each room.</p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
