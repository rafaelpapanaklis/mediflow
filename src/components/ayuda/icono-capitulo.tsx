import {
  BarChart3,
  BookOpen,
  CalendarDays,
  ClipboardList,
  Compass,
  MessageCircle,
  Receipt,
  ShieldCheck,
  Smile,
  Sparkles,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { IconoCapitulo } from "@/lib/ayuda/capitulos";

// Íconos de las categorías: lucide-react, la misma librería del menú del panel
// (Sabina = Sparkles y Ortodoncia = Smile, igual que allá). Trazo fino, un
// solo color (el del acento): nada de ilustraciones ni degradados.
const ICONOS: Record<IconoCapitulo, LucideIcon> = {
  compass: Compass,
  calendar: CalendarDays,
  users: Users,
  clipboard: ClipboardList,
  receipt: Receipt,
  message: MessageCircle,
  sparkles: Sparkles,
  chart: BarChart3,
  smile: Smile,
  shield: ShieldCheck,
  book: BookOpen,
};

export function IconoDeCapitulo({ icono, size = 20 }: { icono: IconoCapitulo; size?: number }) {
  const Icono = ICONOS[icono] ?? BookOpen;
  return <Icono size={size} strokeWidth={1.75} aria-hidden="true" />;
}
