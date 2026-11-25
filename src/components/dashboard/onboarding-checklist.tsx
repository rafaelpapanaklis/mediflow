"use client";
import { useState, useEffect } from "react";
import { CheckCircle, Circle, ChevronDown, ChevronUp, X } from "lucide-react";
import Link from "next/link";
import { STEPS } from "./onboarding-steps";
import { useT } from "@/i18n/i18n-provider";
import { ChecklistRediseno } from "./bloques-rediseno/checklist";
import { VerComo } from "@/components/ayuda/ver-como";
import { ARTICULO_DE_PASO_INICIO } from "@/lib/ayuda/mapa-pantallas";

interface Props {
  completed: string[]; // IDs of completed steps from server
  clinicId:  string;
  /**
   * ¿La clínica ve el rediseño de «Hoy»? Lo decide `app/dashboard/page.tsx`
   * con el interruptor `menu-dos-niveles`. Encendido, el checklist se pinta
   * con la ropa nueva (`bloques-rediseno/checklist.tsx`); el estado, el
   * descarte por clínica y los pasos son los mismos. Sin la prop, o en
   * false, se pinta exactamente como siempre.
   */
  rediseno?: boolean;
}

export function OnboardingChecklist({ completed: initial, clinicId, rediseno = false }: Props) {
  const t = useT();
  const [completed, setCompleted] = useState<Set<string>>(new Set(initial));
  const [collapsed, setCollapsed]  = useState(false);
  const [dismissed, setDismissed]  = useState(false);

  useEffect(() => {
    // Check localStorage to see if user dismissed it
    const d = localStorage.getItem(`onboarding-dismissed-${clinicId}`);
    if (d) setDismissed(true);
  }, [clinicId]);

  function dismiss() {
    localStorage.setItem(`onboarding-dismissed-${clinicId}`, "1");
    setDismissed(true);
  }

  const pct  = Math.round((completed.size / STEPS.length) * 100);
  const done = completed.size >= STEPS.length;

  if (dismissed || done) return null;

  if (rediseno) {
    return (
      <ChecklistRediseno
        completados={completed}
        porcentaje={pct}
        plegado={collapsed}
        onPlegar={() => setCollapsed(!collapsed)}
        onDescartar={dismiss}
      />
    );
  }

  return (
    <div className="mb-6 bg-card border border-border rounded-2xl overflow-hidden shadow-sm">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border">
        <div className="flex items-center gap-2">
          <span className="text-base">🚀</span>
          <div>
            <div className="text-xs font-bold">{t("shell.onboardingChecklist.title")}</div>
            <div className="text-xs text-muted-foreground">{t("shell.onboardingChecklist.completedCount", { done: completed.size, total: STEPS.length })}</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={() => setCollapsed(!collapsed)} className="p-1 hover:bg-muted rounded-lg">
            {collapsed ? <ChevronDown size={14}/> : <ChevronUp size={14}/>}
          </button>
          <button onClick={dismiss} className="p-1 hover:bg-muted rounded-lg text-muted-foreground">
            <X size={14}/>
          </button>
        </div>
      </div>

      {/* Progress bar */}
      <div className="px-4 pt-2">
        <div className="h-1.5 bg-muted rounded-full overflow-hidden">
          <div className="h-full bg-brand-600 rounded-full transition-all duration-500" style={{width:`${pct}%`}} />
        </div>
      </div>

      {/* Steps */}
      {!collapsed && (
        <div className="p-3 space-y-1">
          {STEPS.map(step => {
            const isDone = completed.has(step.id);
            return (
              <div key={step.id} className="flex items-center gap-1 min-w-0">
              <Link href={step.href}
                className={`flex flex-1 min-w-0 items-center gap-3 p-2 rounded-xl transition-colors ${isDone ? "opacity-50" : "hover:bg-muted/50"}`}>
                {isDone
                  ? <CheckCircle size={16} className="text-emerald-500 shrink-0" />
                  : <Circle size={16} className="text-muted-foreground shrink-0" />
                }
                <span className="text-sm shrink-0">{step.emoji}</span>
                <div className="min-w-0">
                  <div className={`text-xs font-semibold truncate ${isDone ? "line-through text-muted-foreground" : ""}`}>{t(`shell.onboarding.${step.id}Label`)}</div>
                  {!isDone && <div className="text-xs text-muted-foreground truncate">{t(`shell.onboarding.${step.id}Desc`)}</div>}
                </div>
              </Link>
              {/* «Ver cómo»: su artículo del Centro de Ayuda (ws1-t1). */}
              {ARTICULO_DE_PASO_INICIO[step.id] && (
                <VerComo slug={ARTICULO_DE_PASO_INICIO[step.id]} texto={t("shell.onboardingSteps.verComo")} />
              )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
