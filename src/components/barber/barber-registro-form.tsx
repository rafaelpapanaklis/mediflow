"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Scissors } from "lucide-react";
import { FormField } from "@/components/public/auth/form-field";
import { BARBER_PASSWORD_WEAK_MESSAGE, problemaContrasenaNueva } from "@/lib/barber/contrasena";
import { PasswordInput } from "@/components/public/auth/password-input";
import { PhoneCountryInput } from "@/components/barber/phone-country-input";
import { BarberCaptcha, type BarberCaptchaHandle } from "@/components/barber/captcha/barber-captcha";
import { BARBER_CAPTCHA_ACTIONS } from "@/lib/barber/captcha-core";
import {
  BARBER_DEFAULT_PHONE_COUNTRY,
  normalizeBarberPhone,
} from "@/lib/barber/phone-countries";
import { apuntarPrimeraVisitaBarber, leerPrimeraVisitaBarber } from "@/lib/barber/origen-navegador";
import { nuevoEventIdRegistroBarber } from "@/lib/barber/medicion-core";
import { medirRegistroBarberNavegador } from "@/lib/barber/medicion-navegador";

/**
 * Llave de sessionStorage: cuando el correo ya tenía cuenta, el registro lo
 * deja aquí y /barber/entrar lo recoge para no pedirlo dos veces. No viaja
 * en la URL (un correo en la URL acaba en los registros del servidor).
 */
export const BARBER_ENTRAR_CORREO_KEY = "dcb_entrar_correo";

const TEAM_SIZES = ["1", "2-3", "4-5", "6+"] as const;
type TeamSize = (typeof TEAM_SIZES)[number];

/** Chip-toggle (mismo patrón que el registro de laboratorios). */
function Chip({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      style={{
        padding: "7px 14px",
        borderRadius: 999,
        fontSize: 12.5,
        fontWeight: 600,
        fontFamily: "inherit",
        cursor: "pointer",
        transition: "all .15s",
        border: selected ? "1px solid #A2612F" : "1px solid var(--ld-border)",
        background: selected ? "rgba(190,122,60,0.16)" : "rgba(255,255,255,0.03)",
        color: selected ? "#814A28" : "var(--ld-fg-muted)",
      }}
    >
      {label}
    </button>
  );
}

/**
 * Alta pública de barbería. Sin selector de especialidad, sin nada clínico.
 * POST /api/barber/auth/register → NO inicia sesión: al terminar manda a la
 * entrada propia del vertical (`loginHref` = /barber/entrar, con el plan
 * elegido en la portada si lo hay). Las rutas llegan como props desde la
 * página (server) para no arrastrar src/lib/barber/marketing.ts al navegador.
 *
 * CORREO REPETIDO (revisión de seguridad 28-nov, m3): el servidor ya NO dice
 * si un correo tiene cuenta. Responde lo mismo que a un alta buena y lo que
 * cambia va al buzón (la liga para confirmar, o las instrucciones para entrar).
 * Por eso la pantalla de «listo» lleva las dos salidas —«Iniciar sesión» y
 * «Recuperar contraseña»— para el que ya tenía cuenta, y no se va sola a la
 * entrada: hay que leer que llegó un correo.
 *
 * Textos en español DURO, a propósito: esta pantalla no pasa por el
 * diccionario (i18n del vertical vive dentro del panel). No agregar llaves
 * de adorno aquí — hay una prueba de alcance que las caza.
 *
 * TELÉFONO: se captura el país por separado (PhoneCountryInput) y el número
 * local pelado; lo que se ENVÍA lo arma normalizeBarberPhone — 10 dígitos
 * limpios en México, E.164 completo fuera. El servidor vuelve a validar con
 * esa misma función: aquí no se decide nada, solo se captura.
 */
export function BarberRegistroForm({
  loginHref,
  forgotHref,
  planName = null,
  planAnual = false,
  captchaSiteKey = null,
}: {
  /** /barber/entrar (con ?plan= si se eligió plan en la portada). */
  loginHref: string;
  forgotHref: string;
  /** Nombre del plan elegido en la portada (sale de la tabla), o null. */
  planName?: string | null;
  /** ¿Se eligió el plan en Anual (?ciclo=anual) y el plan tiene anual en la tabla? */
  planAnual?: boolean;
  /** Llave del SITIO de Turnstile (servidor). null = sin captcha, como antes. */
  captchaSiteKey?: string | null;
}) {
  const captcha = useRef<BarberCaptchaHandle>(null);
  // Origen de anuncio (ws6-t5): si se llega DIRECTO aquí desde el anuncio,
  // esta es la primera visita; si ya había una, no se pisa.
  useEffect(() => {
    apuntarPrimeraVisitaBarber(window.location.pathname, window.location.search);
  }, []);
  const [shopName, setShopName] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  /** Dígitos del número LOCAL (sin lada) + país elegido, por separado. */
  const [phone, setPhone] = useState("");
  const [phoneIso, setPhoneIso] = useState(BARBER_DEFAULT_PHONE_COUNTRY);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [teamSize, setTeamSize] = useState<TeamSize>("1");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  /**
   * Medición (ws6-t2): event_id del CompleteRegistration, UNO por formulario. Viaja
   * en el cuerpo y el servidor lo usa en su envío a Meta solo si creó la barbería;
   * el píxel manda el mismo al terminar. La respuesta del alta no cambia (m3).
   */
  const [metaEventId] = useState(() => nuevoEventIdRegistroBarber());

  /** Deja el correo listo para /barber/entrar (ver BARBER_ENTRAR_CORREO_KEY). */
  function recordarCorreo() {
    try {
      window.sessionStorage.setItem(BARBER_ENTRAR_CORREO_KEY, email.trim());
    } catch {
      /* sin sessionStorage: se vuelve a teclear */
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setPhoneError(null);

    if (!shopName.trim()) return setError("El nombre de la barbería es requerido.");
    if (!firstName.trim()) return setError("Tu nombre es requerido.");
    if (!lastName.trim()) return setError("Tu apellido es requerido.");
    if (!email.trim()) return setError("El correo electrónico es requerido.");
    if (problemaContrasenaNueva(password) === "debil") return setError(BARBER_PASSWORD_WEAK_MESSAGE);
    if (problemaContrasenaNueva(password) === "larga") return setError("Usa 72 caracteres o menos.");

    // Sin número válido NO se envía nada, y el error se pinta bajo el campo.
    // La misma función corre en el servidor: si aquí pasa, allá pasa.
    const tel = normalizeBarberPhone(phoneIso, phone);
    if (!tel.ok) return setPhoneError(tel.error);

    setLoading(true);
    // Captcha (casi nunca se ve). Sin token listo no se manda nada.
    const check = await captcha.current?.getToken();
    // Sin token: el aviso con «Reintentar» lo pinta el propio captcha.
    if (check && !check.ok) {
      setLoading(false);
      return;
    }
    const captchaToken = check?.ok ? check.token : null;
    try {
      const res = await fetch("/api/barber/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopName: shopName.trim(),
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: email.trim(),
          password,
          // MX: 10 dígitos limpios (como siempre). Resto: E.164 completo.
          phone: tel.stored,
          country: tel.iso,
          city: city.trim() || undefined,
          state: state.trim() || undefined,
          teamSize,
          captchaToken,
          // Origen de la primera visita con anuncio (ws6-t5); null si no hubo.
          origen: leerPrimeraVisitaBarber(),
          metaEventId,
        }),
      });

      const data = await res.json().catch(() => ({}));
      // Token de un solo uso: si hay que reintentar, uno nuevo.
      if (captchaToken) captcha.current?.reset();
      if (!res.ok) {
        setError(data?.error ?? "No se pudo completar el registro. Intenta de nuevo.");
        setLoading(false);
        return;
      }

      recordarCorreo();
      // Medición (ws6-t2): CompleteRegistration (píxel, mismo event_id que el
      // servidor) + sign_up (GA4). Nunca lanza ni retrasa la pantalla.
      medirRegistroBarberNavegador(metaEventId);
      setSuccess(true);
    } catch (err: unknown) {
      if (captchaToken) captcha.current?.reset();
      setError(
        err instanceof Error ? err.message : "No se pudo completar el registro. Intenta de nuevo.",
      );
      setLoading(false);
    }
  }

  if (success) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <BarberBrandRow />
        <div
          role="status"
          style={{
            padding: "20px 22px",
            borderRadius: 14,
            background: "rgba(5,150,105,0.08)",
            border: "1px solid rgba(5,150,105,0.25)",
          }}
        >
          <h1
            style={{
              fontFamily: "var(--font-sans, system-ui, sans-serif)",
              fontSize: 22,
              fontWeight: 600,
              letterSpacing: "-0.02em",
              color: "var(--ld-fg)",
              margin: 0,
              marginBottom: 8,
            }}
          >
            ¡Listo! Revisa tu correo
          </h1>
          <p style={{ fontSize: 14, color: "var(--ld-fg-muted)", margin: 0, lineHeight: 1.5 }}>
            Te mandamos un correo a <strong style={{ color: "var(--ld-fg)" }}>{email.trim()}</strong>. Si tu
            barbería es nueva, confirma tu correo con la liga para poder activarla: ya puedes iniciar sesión y elegir
            tu plan, y tu panel se abre en cuanto se confirma el pago.
          </p>
          <p style={{ fontSize: 14, color: "var(--ld-fg-muted)", margin: "10px 0 0", lineHeight: 1.5 }}>
            Si ya tienes cuenta, te mandamos instrucciones para entrar.
          </p>
        </div>
        <Link
          href={loginHref}
          style={{
            width: "100%",
            height: 44,
            display: "grid",
            placeItems: "center",
            borderRadius: 10,
            background: "#A2612F",
            color: "#fff",
            fontSize: 14,
            fontWeight: 600,
            textDecoration: "none",
          }}
        >
          Ir a iniciar sesión
        </Link>
        <Link href={forgotHref} style={{ ...SALIDA_SECUNDARIA, alignSelf: "center" }}>
          Recuperar contraseña
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <BarberBrandRow />

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1
          style={{
            fontSize: 24,
            fontWeight: 700,
            letterSpacing: "-0.02em",
            color: "var(--ld-fg)",
            margin: 0,
          }}
        >
          Registra tu barbería
        </h1>
        <p style={{ fontSize: 13.5, color: "var(--ld-fg-muted)", margin: 0, lineHeight: 1.5 }}>
          {planName
            ? `Crea tu cuenta en un minuto. Después activas tu plan ${planName}${planAnual ? " anual" : ""} con tarjeta.`
            : "Crea tu cuenta en un minuto. Después eliges tu plan y lo activas con tarjeta."}
        </p>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: "10px 14px",
            borderRadius: 10,
            fontSize: 13,
            lineHeight: 1.45,
            color: "#b91c1c",
            background: "rgba(220,38,38,0.08)",
            border: "1px solid rgba(220,38,38,0.25)",
          }}
        >
          {error}
        </div>
      )}

      <FormField
        label="Nombre de la barbería"
        value={shopName}
        onChange={(e) => setShopName(e.target.value)}
        placeholder="Ej. La Cueva del Barbero"
        autoComplete="organization"
        required
      />

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
        <FormField
          label="Tu nombre"
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
          placeholder="Nombre"
          autoComplete="given-name"
          required
        />
        <FormField
          label="Tu apellido"
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
          placeholder="Apellido"
          autoComplete="family-name"
          required
        />
      </div>

      <FormField
        label="Correo electrónico"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="tucorreo@ejemplo.com"
        autoComplete="email"
        required
      />

      <PasswordInput
        label="Contraseña"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="8+ con mayúsculas, minúsculas y números"
        autoComplete="new-password"
        required
      />

      <PhoneCountryInput
        label="Teléfono (WhatsApp)"
        iso={phoneIso}
        onIsoChange={(next) => {
          setPhoneIso(next);
          setPhoneError(null);
        }}
        value={phone}
        onValueChange={(next) => {
          setPhone(next);
          setPhoneError(null);
        }}
        error={phoneError ?? undefined}
        hint="Es nuestro canal para ayudarte a arrancar."
        required
      />

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
        <FormField
          label="Ciudad"
          value={city}
          onChange={(e) => setCity(e.target.value)}
          placeholder="Ciudad"
          autoComplete="address-level2"
        />
        <FormField
          label="Estado"
          value={state}
          onChange={(e) => setState(e.target.value)}
          placeholder="Estado"
          autoComplete="address-level1"
        />
      </div>

      <FormField label="¿Cuántos barberos son?">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {TEAM_SIZES.map((size) => (
            <Chip
              key={size}
              label={size === "1" ? "Solo yo" : size}
              selected={teamSize === size}
              onSelect={() => setTeamSize(size)}
            />
          ))}
        </div>
      </FormField>

      <BarberCaptcha
        ref={captcha}
        siteKey={captchaSiteKey}
        action={BARBER_CAPTCHA_ACTIONS.register}
        locale="es"
        labels={{ error: CAPTCHA_TEXTOS.error, retry: CAPTCHA_TEXTOS.reintentar }}
        textClassName=""
        buttonClassName=""
        buttonStyle={SALIDA_SECUNDARIA}
      />

      <button
        type="submit"
        disabled={loading}
        style={{
          height: 44,
          borderRadius: 10,
          border: "none",
          background: loading ? "#CD9459" : "#A2612F",
          color: "#fff",
          fontSize: 14,
          fontWeight: 600,
          fontFamily: "inherit",
          cursor: loading ? "wait" : "pointer",
          transition: "background .15s",
        }}
      >
        {loading ? "Creando tu barbería…" : "Crear mi barbería"}
      </button>

      <p style={{ fontSize: 12.5, color: "var(--ld-fg-muted)", margin: 0, textAlign: "center" }}>
        ¿Ya tienes cuenta?{" "}
        <Link href={loginHref} style={{ color: "#A2612F", fontWeight: 600, textDecoration: "none" }}>
          Inicia sesión
        </Link>
      </p>
    </form>
  );
}

/**
 * Textos del captcha en el alta. Este formulario está escrito solo en
 * español (como el resto de sus textos); son los mismos de
 * barber.reserva.captcha.* sin cargar el diccionario completo en el bundle.
 */
const CAPTCHA_TEXTOS = {
  error: "No pudimos comprobar que eres una persona.",
  reintentar: "Reintentar",
} as const;

/** Las dos salidas del error «ese correo ya tiene cuenta». */
const SALIDA_BASE = {
  display: "inline-flex",
  alignItems: "center",
  height: 34,
  padding: "0 14px",
  borderRadius: 9,
  fontSize: 13,
  fontWeight: 600,
  textDecoration: "none",
} as const;
const SALIDA_SECUNDARIA = {
  ...SALIDA_BASE,
  background: "#fff",
  color: "#814A28",
  border: "1px solid rgba(162,97,47,0.45)",
} as const;

/** Marca del vertical sobre el formulario. La comparte /barber/entrar. */
export function BarberBrandRow() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <div
        style={{
          width: 30,
          height: 30,
          borderRadius: 9,
          background: "linear-gradient(135deg, #A2612F, #BE7A3C)",
          display: "grid",
          placeItems: "center",
          color: "#fff",
        }}
      >
        <Scissors size={16} />
      </div>
      <span style={{ fontSize: 14.5, fontWeight: 700, color: "var(--ld-fg)", letterSpacing: "-0.01em" }}>
        DaleControl <span style={{ color: "#A2612F" }}>Barber</span>
      </span>
    </div>
  );
}
