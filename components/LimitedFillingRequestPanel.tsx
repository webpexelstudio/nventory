"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { supabase } from "@/lib/supabase";

interface Party {
  id: string;
  name: string;
}

interface Product {
  id: string;
  product_name: string;
  party_id: string;
}

interface MasterCartonOption {
  id: string;
  carton_count: number;
}

interface ProductBomRow {
  component_type?: string | null;
  ml_capacity?: number | null;
  capacity_unit?: "ML" | "GM" | null;
  weight_10_pcs_grams?: number | null;
  qty_per_unit?: number | null;
  quantity?: number | null;
}

interface FillingRequest {
  id: string;
  batch_no: string | null;
  party_name: string;
  product_name: string;
  pcs_requested: number;
  required_date: string;
  status: string;
  created_at: string;
}

interface RequestComponent {
  component_type: string;
  pcs_requested: number;
  weight_10_pcs_grams: number;
  theoretical_weight_kg: number;
}

interface ComponentStockRow {
  component_type: string;
  required_quantity: number | string;
  available_quantity: number | string;
  shortage_quantity: number | string;
}

const fallbackBomRows: ProductBomRow[] = [
  { component_type: "bottle", qty_per_unit: 1, weight_10_pcs_grams: 0 },
  { component_type: "cap", qty_per_unit: 1, weight_10_pcs_grams: 0 },
  { component_type: "nozzle", qty_per_unit: 1, weight_10_pcs_grams: 0 },
  { component_type: "seal", qty_per_unit: 1, weight_10_pcs_grams: 0 },
  { component_type: "carton", qty_per_unit: 0.1, weight_10_pcs_grams: 0 },
];

const requestStatusLabel = (status: string) =>
  status.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());

const fetchComponentStock = async (
  partyId: string,
  productId: string,
  requestedPcs: number
): Promise<ComponentStockRow[]> => {
  const { data, error } = await supabase.rpc("get_limited_filling_component_shortages", {
    p_party_id: partyId,
    p_product_id: productId,
    p_requested_pcs: requestedPcs,
  });
  if (error) throw new Error(error.message);
  return (data ?? []) as ComponentStockRow[];
};

export default function LimitedFillingRequestPanel() {
  const [parties, setParties] = useState<Party[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [masterCartonOptions, setMasterCartonOptions] = useState<MasterCartonOption[]>([]);
  const [requests, setRequests] = useState<FillingRequest[]>([]);
  const [selectedPartyId, setSelectedPartyId] = useState("");
  const [selectedProductId, setSelectedProductId] = useState("");
  const [selectedMasterCartonCount, setSelectedMasterCartonCount] = useState("");
  const [bomRows, setBomRows] = useState<ProductBomRow[]>([]);
  const [quantity, setQuantity] = useState("");
  const [requiredDate, setRequiredDate] = useState(new Date().toISOString().slice(0, 10));
  const [loading, setLoading] = useState(true);
  const [loadingBom, setLoadingBom] = useState(false);
  const [saving, setSaving] = useState(false);
  const [componentStockRows, setComponentStockRows] = useState<ComponentStockRow[]>([]);
  const [componentStockLoading, setComponentStockLoading] = useState(false);
  const [componentStockError, setComponentStockError] = useState("");
  const [stockRefreshKey, setStockRefreshKey] = useState(0);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const bomRequestId = useRef(0);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [partyResult, productResult, masterCartonResult, requestResult] = await Promise.all([
        supabase.from("parties").select("id, name").order("name"),
        supabase.from("products").select("id, product_name, party_id").order("product_name"),
        supabase
          .from("master_carton_options")
          .select("id, carton_count")
          .not("carton_count", "is", null)
          .order("carton_count"),
        supabase
          .from("filling_requests")
          .select("id, batch_no, party_name, product_name, pcs_requested, required_date, status, created_at")
          .order("created_at", { ascending: false }),
      ]);

      if (partyResult.error) throw new Error(`Could not load parties: ${partyResult.error.message}`);
      if (productResult.error) throw new Error(`Could not load products: ${productResult.error.message}`);
      if (masterCartonResult.error) {
        throw new Error(`Could not load master carton options: ${masterCartonResult.error.message}`);
      }
      if (requestResult.error) throw new Error(`Could not load your filling requests: ${requestResult.error.message}`);

      setParties(partyResult.data ?? []);
      setProducts(productResult.data ?? []);
      setMasterCartonOptions((masterCartonResult.data ?? []) as MasterCartonOption[]);
      setRequests((requestResult.data ?? []) as FillingRequest[]);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(loadData);
  }, [loadData]);

  useEffect(() => {
    let active = true;
    let requestSequence = 0;

    if (!selectedPartyId || !selectedProductId) {
      return () => {
        active = false;
      };
    }

    const parsedQuantity = Number(quantity);
    const requestedPcs =
      Number.isSafeInteger(parsedQuantity) && parsedQuantity > 0 ? parsedQuantity : 0;
    const loadComponentStock = async () => {
      const requestId = ++requestSequence;
      setComponentStockLoading(true);
      setComponentStockError("");
      try {
        const rows = await fetchComponentStock(selectedPartyId, selectedProductId, requestedPcs);
        if (active && requestId === requestSequence) setComponentStockRows(rows);
      } catch (stockError) {
        if (active && requestId === requestSequence) {
          setComponentStockError(
            stockError instanceof Error ? stockError.message : String(stockError)
          );
          setComponentStockRows([]);
        }
      } finally {
        if (active && requestId === requestSequence) setComponentStockLoading(false);
      }
    };

    const initialRefresh = window.setTimeout(() => void loadComponentStock(), 200);
    const refreshInterval = window.setInterval(() => void loadComponentStock(), 30000);
    return () => {
      active = false;
      window.clearTimeout(initialRefresh);
      window.clearInterval(refreshInterval);
    };
  }, [quantity, selectedPartyId, selectedProductId, stockRefreshKey]);

  const selectedProduct = useMemo(
    () => products.find((product) => product.id === selectedProductId) ?? null,
    [products, selectedProductId]
  );
  const productsForParty = useMemo(
    () => products.filter((product) => product.party_id === selectedPartyId),
    [products, selectedPartyId]
  );

  const handleProductChange = async (productId: string) => {
    const requestId = ++bomRequestId.current;
    setSelectedProductId(productId);
    setBomRows([]);
    setComponentStockRows([]);
    setComponentStockError("");
    setError("");
    if (!productId) return;

    setLoadingBom(true);
    try {
      const { data, error: bomError } = await supabase
        .from("product_bom")
        .select("*")
        .eq("product_id", productId);
      if (bomError) throw new Error(bomError.message);
      if (requestId === bomRequestId.current) {
        const rows = (data ?? []) as ProductBomRow[];
        setBomRows(rows.length ? rows : fallbackBomRows);
      }
    } catch (bomError) {
      if (requestId === bomRequestId.current) {
        setError(`Could not load product packaging details: ${bomError instanceof Error ? bomError.message : String(bomError)}`);
      }
    } finally {
      if (requestId === bomRequestId.current) setLoadingBom(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSuccess("");

    const selectedParty = parties.find((party) => party.id === selectedPartyId);
    const requestedPcs = Number(quantity);
    const masterCartonCount = Number(selectedMasterCartonCount);
    if (!selectedParty || !selectedProduct || !bomRows.length) {
      setError("Select an allowed party and product.");
      return;
    }
    if (!Number.isSafeInteger(requestedPcs) || requestedPcs <= 0) {
      setError("Quantity must be a whole number greater than zero.");
      return;
    }
    if (!Number.isSafeInteger(masterCartonCount) || masterCartonCount <= 0) {
      setError("Select a valid master carton option.");
      return;
    }
    if (!requiredDate) {
      setError("Enter a required date.");
      return;
    }

    const normalizedComponents = bomRows.map((row) => {
      const componentType = (row.component_type || "component").trim().toLowerCase();
      const rawQuantity = Number(row.qty_per_unit ?? row.quantity);
      const qtyPerUnit = Number.isFinite(rawQuantity) && rawQuantity > 0 ? rawQuantity : 1;
      const weight = Number(row.weight_10_pcs_grams) || 0;
      const componentPcs = requestedPcs * qtyPerUnit;
      return {
        component_type: componentType,
        pcs_requested: componentPcs,
        weight_10_pcs_grams: weight,
        theoretical_weight_kg: (componentPcs * weight) / 10000,
      };
    });
    const packSizeBom = bomRows.find(
      (row) => row.component_type?.toLowerCase() === "bottle" && Number(row.ml_capacity) > 0
    ) ?? bomRows.find(
      (row) => row.component_type?.toLowerCase() === "tube" && Number(row.ml_capacity) > 0
    ) ?? bomRows.find((row) => Number(row.ml_capacity) > 0);
    const totalWeight = normalizedComponents.reduce(
      (sum, component) => sum + component.theoretical_weight_kg,
      0
    );
    const payload = {
      batch_no: null,
      req_code: null,
      mfg_date: null,
      exp_date: null,
      retail_price: null,
      pack_size: packSizeBom?.ml_capacity ?? null,
      pack_unit: packSizeBom?.capacity_unit === "GM" ? "GM" : "ML",
      room_number: null,
      master_carton_count: masterCartonCount,
      master_carton_pcs: null,
      master_cartons_required: null,
      master_carton_warehouse: null,
      master_carton_warehouse_party_id: null,
      party_id: selectedParty.id,
      product_id: selectedProduct.id,
      party_name: selectedParty.name,
      product_name: selectedProduct.product_name,
      pcs_requested: requestedPcs,
      required_date: requiredDate,
      total_weight_kg: totalWeight,
      requested_at: new Date().toLocaleString(),
      status: "PENDING_WAREHOUSE",
      components: normalizedComponents,
      owner_scope: "operations",
    };

    setSaving(true);
    try {
      const stockRows = await fetchComponentStock(
        selectedParty.id,
        selectedProduct.id,
        requestedPcs
      );
      setComponentStockRows(stockRows);
      const shortages = stockRows.filter(
        (stockRow) => Number(stockRow.shortage_quantity) > 0
      );
      if (shortages.length) {
        const details = shortages
          .map((shortage) => {
            const componentName = shortage.component_type.toUpperCase();
            const required = Number(shortage.required_quantity).toLocaleString();
            const available = Number(shortage.available_quantity).toLocaleString();
            const shortageQuantity = Number(shortage.shortage_quantity).toLocaleString();
            return `${componentName}: required ${required}, available ${available} (short ${shortageQuantity})`;
          })
          .join("; ");
        setError(`Not enough component stock for this request. ${details}`);
        return;
      }

      let result = await supabase.from("filling_requests").insert([payload]);
      if (result.error?.message.includes("master_cartons_required")) {
        const fallbackPayload = { ...payload };
        delete (fallbackPayload as { master_cartons_required?: number | null }).master_cartons_required;
        result = await supabase.from("filling_requests").insert([fallbackPayload]);
      }
      if (result.error?.message.includes("components")) {
        const fallbackPayload = { ...payload };
        delete (fallbackPayload as { components?: RequestComponent[] }).components;
        result = await supabase.from("filling_requests").insert([fallbackPayload]);
      }
      if (result.error) throw new Error(result.error.message);

      setSuccess("Filling request submitted. You can see its status below.");
      setSelectedProductId("");
      setSelectedMasterCartonCount("");
      setBomRows([]);
      setQuantity("");
      await loadData();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : String(submitError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-4">
      <header>
        <h2 className="text-lg font-bold text-white">Filling Requests</h2>
        <p className="mt-1 text-xs text-slate-400">
          Submit a request for Nigehban or Maxitech and track your own requests here.
        </p>
      </header>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <form onSubmit={handleSubmit} className="space-y-4 rounded-2xl border border-slate-800 bg-[#121827] p-4 sm:p-6">
          <h2 className="text-base font-bold text-white">New Request</h2>
          {error && (
            <p role="alert" className="rounded-lg border border-rose-800 bg-rose-950/40 p-3 text-sm text-rose-300">
              {error}
            </p>
          )}
          {success && (
            <p role="status" className="rounded-lg border border-emerald-800 bg-emerald-950/40 p-3 text-sm text-emerald-300">
              {success}
            </p>
          )}
          <label className="block space-y-1 text-xs text-slate-300">
            Party
            <select
              value={selectedPartyId}
              onChange={(event) => {
                bomRequestId.current += 1;
                setLoadingBom(false);
                setSelectedPartyId(event.target.value);
                setSelectedProductId("");
                setBomRows([]);
                setComponentStockRows([]);
                setComponentStockError("");
              }}
              required
              disabled={loading || saving}
              className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm text-white"
            >
              <option value="">Select party</option>
              {parties.map((party) => <option key={party.id} value={party.id}>{party.name}</option>)}
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-300">
            Product
            <select
              value={selectedProductId}
              onChange={(event) => void handleProductChange(event.target.value)}
              required
              disabled={!selectedPartyId || loading || saving}
              className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm text-white"
            >
              <option value="">Select product</option>
              {productsForParty.map((product) => (
                <option key={product.id} value={product.id}>{product.product_name}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-xs text-slate-300">
            Master Carton
            <select
              value={selectedMasterCartonCount}
              onChange={(event) => setSelectedMasterCartonCount(event.target.value)}
              required
              disabled={loading || saving || masterCartonOptions.length === 0}
              className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm text-white"
            >
              <option value="">
                {masterCartonOptions.length ? "Select master carton" : "No master carton options configured"}
              </option>
              {masterCartonOptions.map((option) => (
                <option key={option.id} value={option.carton_count}>
                  Carton #{option.carton_count}
                </option>
              ))}
            </select>
          </label>
          {loadingBom && <p className="text-xs text-slate-400">Loading product details...</p>}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs text-slate-300">
              Quantity (pcs)
              <input type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} required className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm text-white" />
            </label>
            <label className="block space-y-1 text-xs text-slate-300 sm:col-span-2">
              Required date
              <input type="date" value={requiredDate} onChange={(event) => setRequiredDate(event.target.value)} required className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] p-2.5 text-sm text-white" />
            </label>
          </div>
          {selectedProductId && (
            <section className="space-y-3 rounded-xl border border-slate-700 bg-[#0b0f19] p-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-bold text-white">Live Component Stock</h3>
                <button
                  type="button"
                  onClick={() => setStockRefreshKey((current) => current + 1)}
                  disabled={componentStockLoading}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  Refresh
                </button>
              </div>
              {componentStockLoading ? (
                <p className="text-xs text-slate-400">Loading latest stock...</p>
              ) : componentStockError ? (
                <p role="alert" className="text-xs text-rose-300">
                  Could not load live component stock: {componentStockError}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-left text-xs">
                    <thead className="text-slate-400">
                      <tr>
                        <th className="py-2 pr-3">Component</th>
                        <th className="py-2 pr-3">Required</th>
                        <th className="py-2 pr-3">Available</th>
                        <th className="py-2">Shortage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {componentStockRows.map((stockRow) => {
                        const shortage = Number(stockRow.shortage_quantity);
                        return (
                          <tr key={stockRow.component_type}>
                            <td className="py-2 pr-3 text-slate-200">
                              {stockRow.component_type}
                            </td>
                            <td className="py-2 pr-3 text-slate-300">
                              {Number(stockRow.required_quantity).toLocaleString()}
                            </td>
                            <td className="py-2 pr-3 text-slate-300">
                              {Number(stockRow.available_quantity).toLocaleString()}
                            </td>
                            <td className={`py-2 ${shortage > 0 ? "text-rose-300" : "text-emerald-300"}`}>
                              {shortage.toLocaleString()}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-[10px] text-slate-500">
                Stock refreshes when quantity changes and every 30 seconds.
              </p>
            </section>
          )}
          <button type="submit" disabled={saving || loading || loadingBom} className="w-full rounded-lg bg-cyan-700 px-4 py-3 text-sm font-bold text-white hover:bg-cyan-600 disabled:opacity-50">
            {saving ? "Submitting..." : "Submit Filling Request"}
          </button>
        </form>

        <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#121827] p-4 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-white">Your Requests</h2>
              <p className="mt-1 text-xs text-slate-400">Read-only status and history for requests you submitted.</p>
            </div>
            <button type="button" onClick={() => void loadData()} disabled={loading} className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50">
              Refresh
            </button>
          </div>
          {loading ? (
            <p className="text-sm text-slate-400">Loading your requests...</p>
          ) : requests.length ? (
            <ul className="divide-y divide-slate-800">
              {requests.map((request) => (
                <li key={request.id} className="space-y-1 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-white">{request.product_name}</p>
                      <p className="text-xs text-slate-400">{request.party_name}{request.batch_no ? ` · Batch ${request.batch_no}` : ""}</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-slate-800 px-2.5 py-1 text-[10px] font-semibold text-cyan-200">
                      {requestStatusLabel(request.status)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">
                    {Number(request.pcs_requested).toLocaleString()} pcs · Required {request.required_date}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-400">You have not submitted any filling requests yet.</p>
          )}
        </section>
      </div>
    </section>
  );
}
