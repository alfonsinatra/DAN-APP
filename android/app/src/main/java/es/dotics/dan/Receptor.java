package es.dotics.dan;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Al encender el móvil o al actualizar la app: vuelve a poner en marcha la ubicación. */
public class Receptor extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        LocationService.arrancar(c);
    }
}
