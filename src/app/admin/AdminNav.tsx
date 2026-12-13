"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Shield, BarChart3, Users, ExternalLink, ScrollText, CreditCard, Activity, Cpu, KeyRound } from "lucide-react";

export default function AdminNav({ adminEmail }: { adminEmail?: string }) {
  const pathname = usePathname();

  const isAnalytics = pathname === "/admin";
  const isUsers = pathname === "/admin/users";
  const isSecurity = pathname === "/admin/security";

  return (
    <header className="sticky top-0 z-40 bg-white border-b border-slate-200 shadow-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <div className="flex items-center space-x-8">
          <div className="flex items-center space-x-3">
            <Link href="/admin" className="font-extrabold text-lg tracking-tight text-slate-900">
              Career Monke
            </Link>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700 uppercase tracking-wider">
              <Shield className="w-3 h-3 text-red-600" />
              Admin
            </span>
          </div>

          <nav className="flex space-x-1" aria-label="Admin Navigation">
            <Link
              href="/admin"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                isAnalytics
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <BarChart3 className="w-4 h-4 text-slate-500" />
              Analytics
            </Link>
            <Link
              href="/admin/security"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                isSecurity
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <KeyRound className="w-4 h-4 text-slate-500" />
              Security
            </Link>
            <Link
              href="/admin/users"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                isUsers
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Users className="w-4 h-4 text-slate-500" />
              Users
            </Link>
            <Link
              href="/admin/billing"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/billing"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <CreditCard className="w-4 h-4 text-slate-500" />
              Billing
            </Link>
            <Link
              href="/admin/scrapers"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/scrapers"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Activity className="w-4 h-4 text-slate-500" />
              Scrapers
            </Link>
            <Link
              href="/admin/sources"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/sources"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Activity className="w-4 h-4 text-slate-500" />
              Sources
            </Link>
            <Link
              href="/admin/ai-usage"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/ai-usage"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Cpu className="w-4 h-4 text-slate-500" />
              AI usage
            </Link>
            <Link
              href="/admin/jobs"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/jobs"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Cpu className="w-4 h-4 text-slate-500" />
              Jobs
            </Link>
            <Link
              href="/admin/companies"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/companies"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Cpu className="w-4 h-4 text-slate-500" />
              Companies
            </Link>
            <Link
              href="/admin/flags"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/flags"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Cpu className="w-4 h-4 text-slate-500" />
              Flags
            </Link>
            <Link
              href="/admin/audit-log"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/audit-log"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <ScrollText className="w-4 h-4 text-slate-500" />
              Audit log
            </Link>
            <Link
              href="/admin/promo-codes"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/promo-codes"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <CreditCard className="w-4 h-4 text-slate-500" />
              Promo codes
            </Link>
            <Link
              href="/admin/usage-abuse"
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                pathname === "/admin/usage-abuse"
                  ? "bg-slate-100 text-slate-900 font-semibold"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Activity className="w-4 h-4 text-slate-500" />
              Usage and abuse
            </Link>
          </nav>
        </div>

        <div className="flex items-center space-x-4">
          <span className="hidden sm:inline-block text-xs text-slate-500 font-mono">
            {adminEmail}
          </span>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-md border border-slate-200 hover:bg-slate-50 transition-colors"
          >
            <span>Exit to Site</span>
            <ExternalLink className="w-3 h-3 text-slate-400" />
          </Link>
        </div>
      </div>
    </header>
  );
}
