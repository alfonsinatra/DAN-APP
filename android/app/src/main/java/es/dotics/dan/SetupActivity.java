package es.dotics.dan;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * Primera pantalla de la app: código del técnico (una vez) y permisos de ubicación.
 * Cuando todo está listo abre DAN (la misma app web de siempre) a pantalla completa.
 */
public class SetupActivity extends Activity {
    private static final int RC_UBICACION = 1, RC_FONDO = 2, RC_NOTIF = 3;
    private static final int AZUL = Color.parseColor("#38BDF8");
    private static final int TEXTO = Color.parseColor("#DCEBFA");
    private static final int GRIS = Color.parseColor("#8AA0B8");

    private boolean ajustes = false;
    private boolean ahoraNo = false;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        LocationService.crearCanales(this);
        ajustes = getIntent().getBooleanExtra("ajustes", false);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        ajustes = intent.getBooleanExtra("ajustes", false);
    }

    @Override
    protected void onResume() {
        super.onResume();
        paso();
    }

    private boolean concedido(String p) {
        return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean preguntado(String k) { return Dan.prefs(this).getBoolean("preguntado_" + k, false); }
    private void marcar(String k) { Dan.prefs(this).edit().putBoolean("preguntado_" + k, true).apply(); }

    /** Decide qué pantalla toca. */
    private void paso() {
        if (Dan.token(this) == null) { vistaLogin(null); return; }
        if (ajustes) { vistaAjustes(); return; }
        if (!ahoraNo && !LocationService.tienePermiso(this)) {
            vista("Ubicación en horario laboral",
                    "DOTICS usa esta app para conocer la ubicación de los técnicos SOLO en horario laboral (" + Dan.horario(this) + ").\n\n"
                            + "• Fuera de ese horario la app no pide tu ubicación.\n"
                            + "• Solo pueden consultarla las personas autorizadas por la empresa.\n\n"
                            + "Pulsa Permitir y elige \"Mientras se usa la app\" (o \"Permitir\").",
                    "Permitir", v -> requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, RC_UBICACION),
                    "Ahora no", v -> { ahoraNo = true; paso(); });
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && !concedido(Manifest.permission.POST_NOTIFICATIONS) && !preguntado("notif")) {
            marcar("notif");
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, RC_NOTIF);
            return;
        }
        if (LocationService.tienePermiso(this) && Build.VERSION.SDK_INT >= 29
                && !concedido(Manifest.permission.ACCESS_BACKGROUND_LOCATION) && !preguntado("fondo")) {
            vista("Un paso más",
                    "Para que la ubicación funcione aunque la app esté cerrada o el móvil se reinicie, "
                            + "en la siguiente pantalla elige \"Permitir todo el tiempo\".\n\n"
                            + "Sigue funcionando solo en horario laboral.",
                    "Continuar", v -> {
                        marcar("fondo");
                        requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, RC_FONDO);
                    },
                    "Ahora no", v -> { marcar("fondo"); paso(); });
            return;
        }
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (LocationService.tienePermiso(this) && !pm.isIgnoringBatteryOptimizations(getPackageName()) && !preguntado("bateria")) {
            vista("Que el móvil no la apague",
                    "Algunos móviles cierran las apps para ahorrar batería. En la siguiente pantalla pulsa \"Permitir\" para que DAN siga activo.",
                    "Continuar", v -> {
                        marcar("bateria");
                        try {
                            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                        } catch (Exception e) { paso(); }
                    },
                    "Ahora no", v -> { marcar("bateria"); paso(); });
            return;
        }
        LocationService.arrancar(this);
        abrirDan();
    }

    private void abrirDan() {
        // Con la dirección en el intent: si no, la librería cree que DAN ya está abierto (el proceso sigue vivo
        // por el servicio de ubicación) y se cierra sin mostrar nada.
        Intent i = new Intent(this, LauncherActivity.class)
                .setData(Uri.parse(BuildConfig.DAN_URL + "/"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(i);
        finish();
    }

    @Override
    public void onRequestPermissionsResult(int rc, String[] p, int[] r) {
        super.onRequestPermissionsResult(rc, p, r);
        if (rc == RC_UBICACION && !LocationService.tienePermiso(this)) ahoraNo = true;
        paso();
    }

    // ---------- Pantallas ----------

    private LinearLayout base(String titulo) {
        ScrollView sv = new ScrollView(this);
        sv.setFillViewport(true);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = dp(28);
        l.setPadding(pad, dp(48), pad, pad);
        sv.addView(l);
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        l.addView(logo, new LinearLayout.LayoutParams(dp(96), dp(96)));
        TextView t = new TextView(this);
        t.setText(titulo);
        t.setTextColor(AZUL);
        t.setTextSize(22);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(20), 0, dp(16));
        l.addView(t);
        setContentView(sv);
        return l;
    }

    private TextView texto(LinearLayout l, String s, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextColor(color);
        t.setTextSize(16);
        t.setLineSpacing(0, 1.2f);
        t.setPadding(0, 0, 0, dp(20));
        l.addView(t, new LinearLayout.LayoutParams(-1, -2));
        return t;
    }

    private Button boton(LinearLayout l, String s, boolean principal, View.OnClickListener c) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextSize(17);
        b.setTextColor(principal ? Color.parseColor("#04121F") : GRIS);
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(14));
        g.setColor(principal ? AZUL : Color.TRANSPARENT);
        b.setBackground(g);
        b.setOnClickListener(c);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(54));
        lp.topMargin = dp(8);
        l.addView(b, lp);
        return b;
    }

    private void vista(String titulo, String msg, String si, View.OnClickListener cSi, String no, View.OnClickListener cNo) {
        LinearLayout l = base(titulo);
        texto(l, msg, TEXTO);
        boton(l, si, true, cSi);
        if (no != null) boton(l, no, false, cNo);
    }

    private void vistaLogin(String error) {
        LinearLayout l = base("D.A.N.");
        texto(l, "Escribe tu código de técnico (el mismo con el que entras en DAN).", TEXTO);
        EditText e = new EditText(this);
        e.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        e.setTextColor(Color.WHITE);
        e.setHintTextColor(GRIS);
        e.setHint("Código");
        e.setTextSize(22);
        e.setGravity(Gravity.CENTER);
        e.setImeOptions(EditorInfo.IME_ACTION_DONE);
        l.addView(e, new LinearLayout.LayoutParams(-1, -2));
        TextView err = texto(l, error == null ? "" : error, Color.parseColor("#F87171"));
        Button b = boton(l, "Entrar", true, null);
        View.OnClickListener entrar = v -> {
            String codigo = e.getText().toString().trim();
            if (codigo.isEmpty()) return;
            b.setEnabled(false);
            b.setText("Entrando…");
            new Thread(() -> {
                String r = Dan.login(this, codigo);
                runOnUiThread(() -> {
                    if (r == null) { ajustes = false; paso(); }
                    else { err.setText(r); b.setEnabled(true); b.setText("Entrar"); }
                });
            }).start();
        };
        b.setOnClickListener(entrar);
        e.setOnEditorActionListener((v, a, k) -> { entrar.onClick(v); return true; });
    }

    private void vistaAjustes() {
        LinearLayout l = base("DAN · " + Dan.nombre(this));
        boolean ubic = LocationService.tienePermiso(this);
        boolean fondo = Build.VERSION.SDK_INT < 29 || concedido(Manifest.permission.ACCESS_BACKGROUND_LOCATION);
        texto(l, "Horario de ubicación: " + Dan.horario(this) + "\n"
                + "Permiso de ubicación: " + (ubic ? (fondo ? "todo el tiempo" : "solo mientras se usa") : "no concedido") + "\n"
                + "Ahora mismo: " + (Dan.enHorario(Dan.horario(this)) ? "en horario laboral" : "fuera de horario (apagada)"), TEXTO);
        boton(l, "Abrir DAN", true, v -> { ajustes = false; paso(); });
        boton(l, "Permisos de la app", false, v -> startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))));
        boton(l, "Cambiar de técnico", false, v -> {
            LocationService.parar(this);
            Dan.salir(this);
            ajustes = false;
            paso();
        });
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
