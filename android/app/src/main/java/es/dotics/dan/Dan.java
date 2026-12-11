package es.dotics.dan;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Datos guardados en el móvil, llamadas al servidor de DAN y horario laboral. */
final class Dan {
    private Dan() {}

    static final String HORARIO_POR_DEFECTO = "L-V 08:00-19:00";

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("dan", Context.MODE_PRIVATE);
    }

    static String token(Context c) { return prefs(c).getString("token", null); }
    static String nombre(Context c) { return prefs(c).getString("nombre", ""); }
    static String horario(Context c) { return prefs(c).getString("horario", HORARIO_POR_DEFECTO); }

    static final class Respuesta {
        final int status;
        final JSONObject json;
        Respuesta(int status, JSONObject json) { this.status = status; this.json = json; }
    }

    /** POST JSON a la API de DAN. Llamar siempre fuera del hilo principal. */
    static Respuesta post(String ruta, JSONObject body, String token) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(BuildConfig.DAN_URL + ruta).openConnection();
        con.setConnectTimeout(15000);
        con.setReadTimeout(20000);
        con.setRequestMethod("POST");
        con.setDoOutput(true);
        con.setRequestProperty("Content-Type", "application/json");
        if (token != null) con.setRequestProperty("Authorization", "Bearer " + token);
        try (OutputStream os = con.getOutputStream()) {
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        }
        int status = con.getResponseCode();
        InputStream is = status >= 400 ? con.getErrorStream() : con.getInputStream();
        String txt = "";
        if (is != null) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            is.close();
            txt = bos.toString("UTF-8");
        }
        con.disconnect();
        JSONObject json;
        try { json = new JSONObject(txt); } catch (Exception e) { json = new JSONObject(); }
        return new Respuesta(status, json);
    }

    /** Entra con el código del técnico. Devuelve null si va bien, o el mensaje de error. */
    static String login(Context c, String codigo) {
        try {
            Respuesta r = post("/api/login", new JSONObject().put("codigo", codigo), null);
            if (r.status == 200 && r.json.has("token")) {
                prefs(c).edit()
                        .putString("token", r.json.getString("token"))
                        .putString("nombre", r.json.optString("nombre"))
                        .putString("codigo", codigo)
                        .apply();
                return null;
            }
            return r.json.optString("error", "No se pudo entrar (" + r.status + ")");
        } catch (Exception e) {
            return "Sin conexión con DAN. Revisa los datos móviles o el wifi.";
        }
    }

    /** Si la sesión caduca (30 días) vuelve a entrar sola con el código guardado. */
    static boolean renovar(Context c) {
        String codigo = prefs(c).getString("codigo", null);
        return codigo != null && login(c, codigo) == null;
    }

    static void salir(Context c) {
        prefs(c).edit().remove("token").remove("codigo").apply();
    }

    // ---------- Horario laboral ("L-V 08:00-19:00", "L-J 08:00-18:00, V 08:00-15:00") ----------

    private static final String DIAS = "LMXJVSD";
    private static final Pattern TRAMO = Pattern.compile("^([LMXJVSD])(?:\\s*-\\s*([LMXJVSD]))?\\s+(\\d{1,2}):(\\d{2})\\s*-\\s*(\\d{1,2}):(\\d{2})$");

    private static Calendar ahora() {
        return Calendar.getInstance(TimeZone.getTimeZone("Europe/Madrid"), new Locale("es", "ES"));
    }

    private static int diaSemana(Calendar cal) { // 0 = lunes ... 6 = domingo
        return (cal.get(Calendar.DAY_OF_WEEK) + 5) % 7;
    }

    static boolean enHorario(String horario) {
        Calendar cal = ahora();
        int dia = diaSemana(cal);
        int min = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE);
        boolean alguno = false;
        for (String parte : horario.split("[,;]+")) {
            Matcher m = TRAMO.matcher(parte.trim().toUpperCase(Locale.ROOT));
            if (!m.matches()) continue;
            alguno = true;
            int d1 = DIAS.indexOf(m.group(1));
            int d2 = m.group(2) != null ? DIAS.indexOf(m.group(2)) : d1;
            int ini = Integer.parseInt(m.group(3)) * 60 + Integer.parseInt(m.group(4));
            int fin = Integer.parseInt(m.group(5)) * 60 + Integer.parseInt(m.group(6));
            if (dia >= d1 && dia <= d2 && min >= ini && min < fin) return true;
        }
        return !alguno && enHorario(HORARIO_POR_DEFECTO);
    }
}
