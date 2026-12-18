"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, RefreshCw, Search } from "lucide-react";
import { useAppAuth } from "@/components/AuthGate";
import { supabase } from "@/lib/supabase";

interface FillingRequest {
  id: string;
  party_id: string;
  product_id: string;
  batch_no: string | null;
  req_code: string | null;
  dispatch_tracking_no: string | null;
  party_name: string;
  product_name: string;
  pcs_requested: number;
  status: string;
  created_at: string | null;
  dispatched_at: string | null;
  received_at: string | null;
  qc_received: boolean;
  qc_received_at: string | null;
  qc_received_by: string | null;
}

interface BatchTrackerEntry {
  id: string;
  party_id: string;
  product_id: string;
  party_name: string;
  product_name: string;
  batch_no: string;
  created_at: string;
}

interface Party {
  id: string;
  name: string;
}

interface Product {
  id: string;
  party_id: string;
  product_name: string;
}

type TrackerFilter = "all" | "material_pending" | "material_done" | "qc_pending" | "qc_received";

const requestStatusDetails = (status: string) => {
  if (status === "PENDING_WAREHOUSE") {
    return { label: "Pending warehouse dispatch", done: false };
  }
  if (status === "DISPATCHED_BY_WAREHOUSE") {
    return { label: "Pending filling receipt", done: false };
  }
  if (status === "RECEIVED_BY_FILLING_INCHARGE" || status === "RECEIVED_AND_VERIFIED") {
    return { label: "Done - received by filling", done: true };
  }
  return { label: status.replaceAll("_", " "), done: false };
};

const formatTimestamp = (value: string | null) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";

const getRequestNumber = (request: Pick<FillingRequest, "batch_no" | "req_code">) =>
  request.batch_no || request.req_code || "—";

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return "An unexpected error occurred.";
}

export default function QcTrackerPage() {
  const { profile } = useAppAuth();
  const [requests, setRequests] = useState<FillingRequest[]>([]);
  const [trackerEntries, setTrackerEntries] = useState<BatchTrackerEntry[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savingEntry, setSavingEntry] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<TrackerFilter>("all");
  const [selectedPartyId, setSelectedPartyId] = useState("");
  const [selectedProductId, setSelectedProductId] = useState("");
  const [batchNumber, setBatchNumber] = useState("");

  const fetchData = useCallback(async () => {
    const [requestResult, entryResult, partyResult, productResult] = await Promise.all([
      supabase
        .from("filling_requests")
        .select(
          "id, party_id, product_id, batch_no, req_code, dispatch_tracking_no, party_name, product_name, pcs_requested, status, created_at, dispatched_at, received_at, qc_received, qc_received_at, qc_received_by"
        )
        .order("created_at", { ascending: false }),
      supabase
        .from("filling_batch_tracker_entries")
        .select("id, party_id, product_id, party_name, product_name, batch_no, created_at")
        .order("created_at", { ascending: false }),
      supabase.from("parties").select("id, name").order("name"),
      supabase.from("products").select("id, party_id, product_name").order("product_name"),
    ]);

    if (requestResult.error) {
      throw new Error(`Could not load filling requests: ${requestResult.error.message}`);
    }
    if (entryResult.error) {
      throw new Error(`Could not load tracked batch numbers: ${entryResult.error.message}`);
    }
    if (partyResult.error) {
      throw new Error(`Could not load companies: ${partyResult.error.message}`);
    }
    if (productResult.error) {
      throw new Error(`Could not load products: ${productResult.error.message}`);
    }

    return {
      requests: (requestResult.data ?? []) as FillingRequest[],
      trackerEntries: (entryResult.data ?? []) as BatchTrackerEntry[],
      parties: (partyResult.data ?? []) as Party[],
      products: (productResult.data ?? []) as Product[],
    };
  }, []);

  const applyData = useCallback((data: Awaited<ReturnType<typeof fetchData>>) => {
    setRequests(data.requests);
    setTrackerEntries(data.trackerEntries);
    setParties(data.parties);
    setProducts(data.products);
  }, []);

  const refreshData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      applyData(await fetchData());
    } catch (loadError: unknown) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [applyData, fetchData]);

  useEffect(() => {
    let active = true;
    void fetchData()
      .then((data) => {
        if (active) applyData(data);
      })
      .catch((loadError: unknown) => {
        if (active) setError(getErrorMessage(loadError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [applyData, fetchData]);

  const normalizedSearch = search.trim().toLowerCase();
  const selectedProducts = products.filter((product) => product.party_id === selectedPartyId);
  const trackedEntries = trackerEntries.map((entry) => {
    const request = requests.find(
      (candidate) =>
        candidate.party_id === entry.party_id &&
        candidate.product_id === entry.product_id &&
        candidate.batch_no?.trim().toLowerCase() === entry.batch_no.trim().toLowerCase()
    );
    const done = request?.status === "RECEIVED_BY_FILLING_INCHARGE" ||
      request?.status === "RECEIVED_AND_VERIFIED";
    return { ...entry, done };
  });
  const visibleTrackerEntries = trackedEntries.filter((entry) =>
    [entry.party_name, entry.product_name, entry.batch_no]
      .some((value) => value.toLowerCase().includes(normalizedSearch))
  );
  const filteredRequests = requests.filter((request) => {
    const materialDone = requestStatusDetails(request.status).done;
    const matchesFilter =
      filter === "all" ||
      (filter === "material_pending" && !materialDone) ||
      (filter === "material_done" && materialDone) ||
      (filter === "qc_pending" && !request.qc_received) ||
      (filter === "qc_received" && request.qc_received);
    const matchesSearch =
      !normalizedSearch ||
      [
        request.party_name,
        request.product_name,
        request.batch_no,
        request.req_code,
        request.dispatch_tracking_no,
      ]
        .some((value) => typeof value === "string" && value.toLowerCase().includes(normalizedSearch));
    return matchesFilter && matchesSearch;
  });

  const addTrackedBatch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");

    const selectedParty = parties.find((party) => party.id === selectedPartyId);
    const selectedProduct = products.find(
      (product) => product.id === selectedProductId && product.party_id === selectedPartyId
    );
    const normalizedBatchNumber = batchNumber.trim();
    if (!selectedParty || !selectedProduct || !normalizedBatchNumber) {
      setError("Select a company and product, then enter the batch number.");
      return;
    }

    setSavingEntry(true);
    try {
      const { error: insertError } = await supabase
        .from("filling_batch_tracker_entries")
        .insert({
          party_id: selectedParty.id,
          product_id: selectedProduct.id,
          party_name: selectedParty.name,
          product_name: selectedProduct.product_name,
          batch_no: normalizedBatchNumber,
        });
      if (insertError) throw insertError;

      setBatchNumber("");
      await refreshData();
    } catch (insertError: unknown) {
      setError(`Could not add the batch number: ${getErrorMessage(insertError)}`);
    } finally {
      setSavingEntry(false);
    }
  };

  const materialPendingCount = requests.filter(
    (request) => !requestStatusDetails(request.status).done
  ).length;
  const qcReceivedCount = requests.filter((request) => request.qc_received).length;

  const updateQcStatus = async (request: FillingRequest) => {
    if (request.qc_received && !window.confirm("Change this QC status back to Pending?")) return;

    setSavingId(request.id);
    setError("");
    try {
      const { error: updateError } = await supabase
        .from("filling_requests")
        .update({ qc_received: !request.qc_received })
        .eq("id", request.id);

      if (updateError) throw updateError;
      applyData(await fetchData());
    } catch (updateError: unknown) {
      setError(`Could not update QC status: ${getErrorMessage(updateError)}`);
    } finally {
      setSavingId(null);
    }
  };

  if (profile?.role !== "admin") {
    return (
      <main className="min-h-screen bg-[#0b0f19] p-6 text-slate-100">
        <p role="alert" className="mx-auto max-w-3xl rounded-xl border border-rose-800 bg-rose-950/40 p-4">
          Only administrators can access the QC tracker.
        </p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#0b0f19] p-4 text-slate-100 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-5">
          <div className="space-y-2">
            <Link
              href="/admin"
              className="inline-flex items-center gap-2 text-sm font-semibold text-slate-400 transition hover:text-white"
            >
              <ArrowLeft size={16} /> Admin dashboard
            </Link>
            <p className="text-xs font-bold uppercase tracking-widest text-cyan-400">Admin only</p>
            <h1 className="text-2xl font-extrabold text-white sm:text-3xl">Filling &amp; QC Tracker</h1>
            <p className="max-w-3xl text-sm text-slate-400">
              Track each company, product, batch and dispatch number with the current QC status.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshData()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#121827] px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
        </header>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-700/60 bg-rose-950/40 p-4 text-sm text-rose-300">
            {error}
          </div>
        )}

        <section aria-label="Tracker summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <SummaryCard label="Total requests" value={requests.length} />
          <SummaryCard label="Material pending" value={materialPendingCount} />
          <SummaryCard label="QC pending" value={requests.length - qcReceivedCount} />
          <SummaryCard label="QC received" value={qcReceivedCount} />
        </section>

        <section className="space-y-5 rounded-2xl border border-slate-800 bg-[#121827] p-4 shadow-xl sm:p-6">
          <div>
            <h2 className="text-lg font-bold text-white">Add a batch number to track</h2>
            <p className="mt-1 text-xs text-slate-400">
              It will appear as Pending on the Filling page. It becomes Done when the matching filling request is received by filling.
            </p>
          </div>
          <form onSubmit={addTrackedBatch} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-xs font-semibold text-slate-300">
              Company
              <select
                required
                value={selectedPartyId}
                onChange={(event) => {
                  setSelectedPartyId(event.target.value);
                  setSelectedProductId("");
                }}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-3 py-2.5 text-sm text-white"
              >
                <option value="">Select company</option>
                {parties.map((party) => <option key={party.id} value={party.id}>{party.name}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-xs font-semibold text-slate-300">
              Product
              <select
                required
                value={selectedProductId}
                onChange={(event) => setSelectedProductId(event.target.value)}
                disabled={!selectedPartyId}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-3 py-2.5 text-sm text-white disabled:opacity-50"
              >
                <option value="">Select product</option>
                {selectedProducts.map((product) => (
                  <option key={product.id} value={product.id}>{product.product_name}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-semibold text-slate-300">
              Batch number
              <input
                required
                value={batchNumber}
                onChange={(event) => setBatchNumber(event.target.value)}
                maxLength={120}
                placeholder="Enter your number"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-3 py-2.5 text-sm text-white"
              />
            </label>
            <button
              type="submit"
              disabled={savingEntry || loading}
              className="self-end rounded-lg bg-cyan-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {savingEntry ? "Saving..." : "Add batch"}
            </button>
          </form>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="bg-[#0b0f19] text-xs uppercase text-slate-400">
                <tr>
                  <th className="p-3">Company</th>
                  <th className="p-3">Product</th>
                  <th className="p-3">Batch number</th>
                  <th className="p-3">Filling request status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {loading ? (
                  <tr><td colSpan={4} className="p-6 text-center text-slate-400">Loading tracked batch numbers...</td></tr>
                ) : visibleTrackerEntries.length === 0 ? (
                  <tr><td colSpan={4} className="p-6 text-center text-slate-400">No tracked batch numbers found.</td></tr>
                ) : (
                  visibleTrackerEntries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="p-3 font-semibold text-white">{entry.party_name}</td>
                      <td className="p-3 text-emerald-300">{entry.product_name}</td>
                      <td className="p-3 font-mono font-bold text-purple-300">{entry.batch_no}</td>
                      <td className="p-3">
                        <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                          entry.done
                            ? "border-emerald-800 bg-emerald-950/60 text-emerald-300"
                            : "border-amber-800 bg-amber-950/50 text-amber-300"
                        }`}>
                          {entry.done ? "Done - received by filling" : "Pending"}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#121827] p-4 shadow-xl sm:p-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="text-lg font-bold text-white">Filling requests</h2>
              <p className="mt-1 text-xs text-slate-400">View the current material and QC status for each request.</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="relative">
                <span className="sr-only">Search company, product, or request number</span>
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search company, product, number"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] py-2 pl-9 pr-3 text-sm text-white sm:w-72"
                />
              </label>
              <label>
                <span className="sr-only">Filter requests</span>
                <select
                  value={filter}
                  onChange={(event) => setFilter(event.target.value as TrackerFilter)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0f19] px-3 py-2 text-sm text-white sm:w-auto"
                >
                  <option value="all">All requests</option>
                  <option value="material_pending">Material pending</option>
                  <option value="material_done">Material done</option>
                  <option value="qc_pending">QC pending</option>
                  <option value="qc_received">QC received</option>
                </select>
              </label>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] text-left text-sm">
              <thead className="bg-[#0b0f19] text-xs uppercase text-slate-400">
                <tr>
                  <th className="p-3">Company / Product</th>
                  <th className="p-3">Batch / Dispatch No.</th>
                  <th className="p-3 text-right">Quantity</th>
                  <th className="p-3">Material status</th>
                  <th className="p-3">QC received</th>
                  <th className="p-3">QC updated by / at</th>
                  <th className="p-3 text-right">Admin action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {loading ? (
                  <tr><td colSpan={7} className="p-8 text-center text-slate-400">Loading filling and QC records...</td></tr>
                ) : filteredRequests.length === 0 ? (
                  <tr><td colSpan={7} className="p-8 text-center text-slate-400">No matching filling requests.</td></tr>
                ) : (
                  filteredRequests.map((request) => {
                    const materialStatus = requestStatusDetails(request.status);
                    return (
                      <tr key={request.id} className="align-top hover:bg-slate-800/30">
                        <td className="p-3">
                          <div className="font-bold text-white">{request.party_name}</div>
                          <div className="mt-1 text-xs text-emerald-300">{request.product_name}</div>
                        </td>
                        <td className="p-3 font-mono text-xs">
                          <div className="font-bold text-purple-300">{getRequestNumber(request)}</div>
                          <div className="mt-1 text-cyan-300">Dispatch: {request.dispatch_tracking_no || "Pending"}</div>
                        </td>
                        <td className="p-3 text-right font-mono font-semibold text-amber-300">
                          {Number(request.pcs_requested || 0).toLocaleString()} pcs
                        </td>
                        <td className="p-3">
                          <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${
                            materialStatus.done
                              ? "border-emerald-800 bg-emerald-950/60 text-emerald-300"
                              : "border-amber-800 bg-amber-950/50 text-amber-300"
                          }`}>
                            {materialStatus.label}
                          </span>
                        </td>
                        <td className="p-3">
                          <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${
                            request.qc_received
                              ? "border-emerald-800 bg-emerald-950/60 text-emerald-300"
                              : "border-slate-700 bg-slate-900 text-slate-300"
                          }`}>
                            {request.qc_received ? "Received" : "Pending"}
                          </span>
                        </td>
                        <td className="p-3 text-xs text-slate-300">
                          {request.qc_received ? (
                            <>
                              <div className="font-semibold text-white">{request.qc_received_by || "Admin"}</div>
                              <div className="mt-1 text-slate-400">{formatTimestamp(request.qc_received_at)}</div>
                            </>
                          ) : (
                            <span className="text-slate-500">Not received yet</span>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <button
                            type="button"
                            onClick={() => void updateQcStatus(request)}
                            disabled={savingId !== null}
                            className={`rounded-lg px-3 py-2 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                              request.qc_received
                                ? "border border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700"
                                : "bg-cyan-600 text-white hover:bg-cyan-500"
                            }`}
                          >
                            {savingId === request.id
                              ? "Saving..."
                              : request.qc_received
                                ? "Mark pending"
                                : "Mark QC received"}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

      </div>
    </main>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-[#121827] p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p className="mt-2 text-2xl font-extrabold text-white">{value.toLocaleString()}</p>
    </div>
  );
}
