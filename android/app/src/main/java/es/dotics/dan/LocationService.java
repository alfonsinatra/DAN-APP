package es.dotics.dan;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;

import com.google.android.gms.location.CurrentLocationRequest;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Servicio de ubicación de DAN.
 * - Solo dentro del horario laboral manda la posición al servidor (cada ~3 minutos, precisión media).
 * - Si alguien autorizado ha pedido la ubicación, manda enseguida una posición precisa.
 * - Avisa al técnico cada vez que alguien consulta su ubicación.
 * - Fuera de horario NO pide la ubicación al sistema (solo se despierta para ver si empieza la jornada).
 */
public class LocationService extends Service {
    static final String CANAL_SERVICIO = "servicio";
    static final String CANAL_CONSULTAS = "consultas";
    static final int ID_NOTIF = 1;
    static final String ACCION_REVISAR = "es.dotics.dan.REVISAR";

    private static final long INTERVALO_MS = 3 * 60_000L;

    private FusedLocationProviderClient fused;
    private HandlerThread hilo;
    private Handler red;
    private boolean siguiendo = false;
    private boolean pidiendoPrecisa = false;

    private final LocationCallback callback = new LocationCallback() {
        @Override
        public void onLocationResult(LocationResult r) {
            Location l = r.getLastLocation();
            if (l != null) enviar(l, false);
        }
    };

    static void arrancar(Context c) {
        if (Dan.token(c) == null || !tienePermiso(c)) return;
        Intent i = new Intent(c, LocationService.class).setAction(ACCION_REVISAR);
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (Exception ignored) {
            // Android puede impedir arrancarlo desde segundo plano; se arrancará al abrir la app
        }
    }

    static void parar(Context c) {
        c.stopService(new Intent(c, LocationService.class));
    }

    static boolean tienePermiso(Context c) {
        return c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || c.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        crearCanales(this);
        fused = LocationServices.getFusedLocationProviderClient(this);
        hilo = new HandlerThread("dan-red");
        hilo.start();
        red = new Handler(hilo.getLooper());
        IntentFilter f = new IntentFilter(ACCION_REVISAR);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(alarma, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(alarma, f);
    }

    // Despertador cada 10 minutos (también con el móvil en reposo) para encender/apagar según el horario
    private final BroadcastReceiver alarma = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) { revisar(); }
    };

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        boolean horario = Dan.enHorario(Dan.horario(this));
        Notification n = notificacion(horario ? "Ubicación activa (horario laboral)" : "Fuera de horario: ubicación apagada");
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID_NOTIF, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(ID_NOTIF, n);
        } catch (Exception e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (Dan.token(this) == null || !tienePermiso(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        revisar();
        return START_STICKY;
    }

    /** Enciende o apaga la ubicación según el horario y programa la próxima revisión. */
    private void revisar() {
        boolean horario = Dan.enHorario(Dan.horario(this));
        if (horario && !siguiendo) {
            LocationRequest req = new LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, INTERVALO_MS)
                    .setMinUpdateIntervalMillis(60_000L)
                    .setMaxUpdateDelayMillis(INTERVALO_MS)
                    .build();
            try {
                fused.requestLocationUpdates(req, callback, Looper.getMainLooper());
                siguiendo = true;
            } catch (SecurityException e) {
                stopSelf();
                return;
            }
        } else if (!horario && siguiendo) {
            fused.removeLocationUpdates(callback);
            siguiendo = false;
        }
        actualizarNotificacion(horario ? "Ubicación activa (horario laboral)" : "Fuera de horario: ubicación apagada");
        programarRevision();
    }

    private void programarRevision() {
        AlarmManager am = (AlarmManager) getSystemService(ALARM_SERVICE);
        Intent i = new Intent(ACCION_REVISAR).setPackage(getPackageName());
        PendingIntent pi = PendingIntent.getBroadcast(this, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        long cuando = SystemClock.elapsedRealtime() + 10 * 60_000L;
        if (Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, cuando, pi);
        else am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, cuando, pi);
    }

    private void pedirPrecisa() {
        if (pidiendoPrecisa) return;
        pidiendoPrecisa = true;
        CurrentLocationRequest req = new CurrentLocationRequest.Builder()
                .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
                .setMaxUpdateAgeMillis(30_000L)
                .setDurationMillis(60_000L)
                .build();
        try {
            fused.getCurrentLocation(req, null).addOnCompleteListener(t -> {
                pidiendoPrecisa = false;
                Location l = t.isSuccessful() ? t.getResult() : null;
                if (l != null) enviar(l, true);
            });
        } catch (SecurityException e) {
            pidiendoPrecisa = false;
        }
    }

    private void enviar(Location l, boolean precisa) {
        if (!Dan.enHorario(Dan.horario(this))) { revisar(); return; }
        final int bateria = bateria();
        red.post(() -> {
            try {
                JSONObject body = new JSONObject()
                        .put("lat", l.getLatitude())
                        .put("lng", l.getLongitude())
                        .put("acc", l.hasAccuracy() ? l.getAccuracy() : 0)
                        .put("bat", bateria)
                        .put("precisa", precisa);
                Dan.Respuesta r = Dan.post("/api/ubicacion", body, Dan.token(this));
                if (r.status == 401) {
                    if (Dan.renovar(this)) r = Dan.post("/api/ubicacion", body, Dan.token(this));
                    if (r.status == 401) { sesionCaducada(); return; }
                }
                if (r.status != 200) return;
                String h = r.json.optString("horario", "");
                if (!h.isEmpty()) Dan.prefs(this).edit().putString("horario", h).apply();
                avisarConsultas(r.json.optJSONArray("consultas"));
                if (r.json.optBoolean("pendiente")) new Handler(Looper.getMainLooper()).post(this::pedirPrecisa);
            } catch (Exception ignored) {
                // sin cobertura: se reintenta en la siguiente posición
            }
        });
    }

    /** Aviso al técnico de cada consulta nueva de su ubicación. */
    private void avisarConsultas(JSONArray consultas) {
        if (consultas == null) return;
        SharedPreferences p = Dan.prefs(this);
        long visto = p.getLong("ultima_consulta", 0);
        long max = visto;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        for (int i = 0; i < consultas.length(); i++) {
            JSONObject c = consultas.optJSONObject(i);
            if (c == null) continue;
            long cuando = c.optLong("cuando");
            if (cuando <= visto) continue;
            max = Math.max(max, cuando);
            Notification n = builder(CANAL_CONSULTAS)
                    .setContentTitle("Han consultado tu ubicación")
                    .setContentText(c.optString("quien") + " ha consultado tu ubicación a las " + c.optString("hora"))
                    .setAutoCancel(true)
                    .build();
            nm.notify((int) (cuando % 100000) + 100, n);
        }
        if (max > visto) p.edit().putLong("ultima_consulta", max).apply();
    }

    private void sesionCaducada() {
        Dan.salir(this);
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        nm.notify(2, builder(CANAL_CONSULTAS)
                .setContentTitle("DAN: vuelve a entrar")
                .setContentText("Tu código ha cambiado. Abre DAN y escribe tu código de técnico.")
                .setAutoCancel(true).build());
        stopSelf();
    }

    private int bateria() {
        BatteryManager bm = (BatteryManager) getSystemService(BATTERY_SERVICE);
        return bm != null ? bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) : -1;
    }

    // ---------- Notificaciones ----------

    static void crearCanales(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel s = new NotificationChannel(CANAL_SERVICIO, "Ubicación en horario laboral", NotificationManager.IMPORTANCE_LOW);
        s.setShowBadge(false);
        nm.createNotificationChannel(s);
        nm.createNotificationChannel(new NotificationChannel(CANAL_CONSULTAS, "Consultas de mi ubicación", NotificationManager.IMPORTANCE_DEFAULT));
    }

    private Notification.Builder builder(String canal) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, canal) : new Notification.Builder(this);
        Intent abrir = new Intent(this, SetupActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("ajustes", true);
        b.setSmallIcon(R.drawable.ic_notif)
                .setContentIntent(PendingIntent.getActivity(this, 0, abrir, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        return b;
    }

    private Notification notificacion(String texto) {
        return builder(CANAL_SERVICIO)
                .setContentTitle("DAN · " + Dan.nombre(this))
                .setContentText(texto)
                .setOngoing(true)
                .build();
    }

    private void actualizarNotificacion(String texto) {
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(ID_NOTIF, notificacion(texto));
    }

    @Override
    public void onDestroy() {
        if (siguiendo) fused.removeLocationUpdates(callback);
        try { unregisterReceiver(alarma); } catch (Exception ignored) {}
        AlarmManager am = (AlarmManager) getSystemService(ALARM_SERVICE);
        am.cancel(PendingIntent.getBroadcast(this, 1, new Intent(ACCION_REVISAR).setPackage(getPackageName()), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        hilo.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
