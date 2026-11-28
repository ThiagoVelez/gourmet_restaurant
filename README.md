# Restaurante - sistema de pedidos

Sistema para tomar pedidos desde el celular de los meseros, imprimir comandas en cocina y barra, y cobrar en caja.
Funciona solo en la red local del restaurante: no necesita internet.

## Instalación (una sola vez, en el computador del restaurante)

1. Instale **Node.js 22 LTS** desde <https://nodejs.org> (opción "LTS"). Hágalo con internet; después ya no se necesita.
2. Descargue este proyecto (botón "Code" > "Download ZIP") y descomprímalo, por ejemplo en `C:\restaurante`.
3. Abra una terminal (PowerShell) dentro de esa carpeta y ejecute, en orden:

   ```
   npm ci
   npm run build
   npm run setup -- --name "Nombre del dueño" --username dueno --password SuClaveSegura
   npm start
   ```

   - `npm ci` instala lo necesario.
   - `npm run build` prepara la pantalla de la aplicación.
   - `npm run setup` crea el usuario dueño y las mesas iniciales (solo se hace una vez).
   - `npm start` enciende el sistema. Déjelo abierto mientras el restaurante trabaja.

## Que arranque solo con el computador (Windows)

**Antes**, apague el sistema que encendió a mano con `npm start` (cierre esa ventana de PowerShell).
Solo puede haber un sistema encendido a la vez: si ya hay uno, el nuevo se niega a arrancar con el mensaje
"Ya hay un servidor del restaurante corriendo".

Luego abra PowerShell **como Administrador** en la carpeta del proyecto y ejecute:

```
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
```

Esto crea la tarea "Restaurante", que enciende el sistema al prender el computador y lo reinicia si se cae
(lo vuelve a intentar cada minuto), y abre los puertos 80 y 8080 en el firewall de Windows para los celulares.

**Verifique en el computador del restaurante** que la tarea arrancó: abra en el navegador `http://localhost`
(o `http://localhost:8080`). La tarea corre como la cuenta del sistema (SYSTEM), así que Node.js y npm deben estar
en el PATH del sistema, no solo en el de su usuario: el instalador oficial de Node.js lo hace por defecto. Si no abre,
revise los registros (ver abajo) o reinstale Node.js marcando "Add to PATH".

## Dirección fija en el router

Para que los celulares siempre encuentren el sistema, el computador debe tener siempre la misma dirección (IP).
En el router, busque "reserva de DHCP" o "IP estática" y asigne una dirección fija al computador.
Pida ayuda a quien instaló su internet si no encuentra esa opción.

## Red WiFi solo para el personal

Conecte el computador y los celulares de los meseros a una red WiFi **solo para el personal**, con clave, distinta
de la WiFi que se ofrece a los clientes. El sistema funciona sin cifrado (HTTP) dentro de la red local, así que
nadie ajeno al restaurante debe estar conectado a esa red.

## Configurar las impresoras

Ingrese como dueño o administrador, vaya a **Administración > Impresoras** y escriba la dirección IP y el puerto
(normalmente 9100) de cada impresora de cocina, barra y caja. Use el botón de prueba para verificar que imprime.

## Meseros: conectar el celular

1. Con el celular conectado al WiFi del restaurante, escanee el **código QR** que aparece en Administración
   (el sistema muestra allí las direcciones disponibles).
2. Se abre la aplicación en el navegador; ingrese con su PIN de 4 dígitos.
3. Opcional: "Agregar a pantalla de inicio" para tener un acceso directo.

Los meseros solo pueden tomar pedidos cuando el dueño o administrador ha abierto el turno.

## Copias de seguridad

Cada día, el sistema guarda una copia de la base de datos en `data\backups` (se conservan las últimas 30).
Para estar tranquilo, copie esa carpeta de vez en cuando a una memoria USB.

## Registros (para soporte técnico)

El sistema anota lo que pasa en `data\logs\servidor-AAAA-MM-DD.log` (un archivo por día, se conservan 30 días).
Si algo falla, esos archivos ayudan a quien le dé soporte a encontrar la causa.

## Si el puerto 80 está ocupado

El sistema intenta usar el puerto 80 y, si Windows no le da permiso, usa el 8080 (en ese caso la dirección termina
en `:8080`). Si el puerto 80 ya lo está usando otro programa (por ejemplo, otro sistema del restaurante ya encendido),
no arranca y muestra un mensaje: cierre el otro programa y vuelva a intentar.
