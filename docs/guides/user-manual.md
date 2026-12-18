# FiberCore OSS — User Manual

| Field | Value |
|---|---|
| Document | FC-GUIDE-USR |
| Applies to | 0.9.0-dev web UI |
| Audience | NOC operators, provisioning agents, network engineers, field technicians, storekeepers, planners |
| See also | [Administrator manual](administrator-manual.md) (users, roles, keys, webhooks, settings) |

FiberCore shows you only what your role allows. If a menu item or a button described here is missing or greyed out, your role does not include it, or the OLT's driver does not support the action. A greyed-out button always says why when you point at it or focus it.

---

## 1. Getting started

### 1.1 Signing in

Open the address your administrator gave you, enter your email and password, and, if two-step sign-in is on, the 6-digit code from your authenticator app. The first time, you may be asked to **choose your own password** (at least 12 characters, not a common password, not containing your email name) and to **set up two-step sign-in**.

If your organisation uses **single sign-on**, choose **Sign in with …** (or **Use single sign-on** and enter your work email): you sign in at your organisation's page and come back signed in, on the page you were opening. FiberCore may still ask for the code of its own authenticator app if you set one up.

After 5 wrong passwords in a row the account is locked for a short time (1 minute, doubling up to 60 minutes). Ask an administrator if you are locked out.

### 1.2 The screen

- **Sidebar** (a drawer on phones): *Dashboard*; *Network* (OLTs, ONUs, Unconfigured, Fibre network, Map, Field, Stock); *Service* (Service templates); *Operations* (Alarms, Jobs); *Administration*. Counters show ONUs waiting for authorization and urgent alarms.
- **Search everything:** press **Ctrl K** or **/** and type a serial number, customer reference, OLT name or page name.
- **Keyboard:** `g` then `d` Dashboard, `o` ONUs, `u` Unconfigured, `l` OLTs, `a` Alarms, `j` Jobs. In lists, `j`/`k` move and Enter opens.
- **Live indicator:** at the top. *Live* means changes appear by themselves. You can pause it.
- **Light/dark** toggle, and your **name** (My account) at the top right.

### 1.3 My account

Profile; **change password** (your other sessions are signed out); **two-step sign-in** (scan the setup key or open the `otpauth://` link on your phone, confirm with a code, and keep the **recovery codes** shown once); **where you are signed in**, with sign-out per session; **language**: English, Français, Kiswahili, العربية (right-to-left) or the browser's language.

### 1.4 Jobs: how actions work

Anything that talks to an OLT (reboot, authorize, sync, back up, discover) runs as a **job**. You see its steps live. If a step fails, FiberCore undoes the steps already done (rollback) and tells you what went wrong. The **Jobs** page lists all jobs; open one to see its steps, the commands sent, errors and the result. A job link can be shared.

---

## 2. Daily monitoring

### 2.1 Dashboard

ONUs online (the large number), offline and loss-of-signal (LOS) counts, weak signal, and active alarms by severity. Every tile opens the matching filtered list. A banner shows open incidents. Below: status bar, online share per OLT, receive-power histogram (with the −25 and −27 dBm lines), ONUs waiting for authorization and recent jobs.

### 2.2 Alarms and incidents

**Alarms** lists active and acknowledged alarms, filtered by severity. **Acknowledge** tells colleagues you are on it. Alarms clear themselves when the condition ends.

The **Incidents** tab groups related alarms: when many ONUs behind one splitter or PON port go down together, FiberCore raises one incident with the **probable cause** (for example "fibre cut before splitter S-12"), its location, how many ONUs are affected and recovered, and how confident it is. Work the incident, not the hundreds of alarms.

During a **maintenance window** set by an administrator, alarms for the chosen OLTs can be silenced.

### 2.3 ONUs

The ONU list has saved views (all, offline/LOS, weak signal, online), filters (text, OLT, status, signal) and columns you can show, hide and reorder. **Save view** keeps your filters and columns, privately or shared with everyone. The address bar holds the filters, so a link shows the same list.

Select ONUs with the checkbox (or `x`/Space) for **bulk Reboot, Disable, Enable**. Above 50 ONUs you type the count to confirm. ONUs the action does not apply to are skipped and counted.

### 2.4 ONU detail

Status, receive power (Rx), location and device. Actions: **Reboot**, **Disable/Enable**, **Factory reset**, **Delete** (type to confirm), **Edit** (customer reference, description, address, tags; this changes FiberCore's record, not the OLT). Charts: Rx over 24 h / 7 d / 30 d with the warning and critical lines, traffic over 24 h, status history. The **Fibre path** tab shows the documented path from the PON port through the splitters to the ONU, the expected loss and Rx against the measured Rx, and a verdict (as expected, excess loss, over budget).

Every chart has a table view and can be read with the keyboard.

### 2.5 OLTs

The OLT list shows reachability, vendor, firmware, ONU and PON counts, and the last sync and backup. The OLT page shows device facts, the busiest PON ports, **what the driver can and cannot do** on this OLT, and buttons for **Sync**, **Discover** and **Back up config**. The **Config backups** tab lists configuration snapshots; **Compare** any two (added lines `+`, removed lines `−`), **View** or **Download** a snapshot.

---

## 3. Connecting new customers

### 3.1 Authorize an ONU

1. Install and power the ONU. Within a few minutes it appears in **Unconfigured** (or press **Discover** on the OLT page), with model, PON port, Rx and when it was first seen.
2. Click **Authorize**. The service template is preselected. Enter the **customer reference** and a description.
3. Optional: **Preview commands** shows exactly what will be sent to the OLT. Nothing is sent.
4. Click **Authorize**. Watch the steps. On success, **Open ONU** or **Authorize next**.
5. Not yours? **Ignore** hides it for 7 days.

If your organisation uses **auto-authorization rules**, matching ONUs are authorized without anyone clicking: they appear directly in the ONU list.

### 3.2 Service templates

A template describes a service once (line and service profiles, VLANs, up to 16 services). Network engineers edit them in **Service templates**. Saving a changed template creates a **new version**; existing ONUs keep their version until re-provisioned.

---

## 4. Fibre network, map and field work

### 4.1 Fibre network (documentation of the passive plant)

**Fibre network** → pick an OLT and a PON port. The tree shows each splitter (ratio, loss, ports used, ONUs behind it and how many are down) and each ONU. You can **Add splitter**, **Place ONU** on a free splitter port, **Move** and **Remove**. **Mismatches** lists ONUs that report from a different PON port than the one they are documented on. This only changes the documentation; nothing is sent to the OLT.

The **Panels and splices** tab documents ODF and patch panels and splice closures at a node:

- **Add ports** creates a run of panel ports (for example 1–24) and patches each to a fibre.
- **Splices** joins two fibres in a closure with the measured loss.
- **Trace** from any fibre follows the splices to the far end and adds up the loss (fibre attenuation, splices, connectors), so you know where a fibre goes before you go to site.

### 4.2 Map

Sites, OLTs, enclosures, poles and ONUs with coordinates. Drag or use the arrow keys to move; wheel, double-click or +/− to zoom; 0 fits everything. Select a marker for details and **Open ONU / Open OLT / PON trees / Directions**. **List** shows the same markers as a table. The map link keeps the view.

### 4.3 Field view (phone)

Open **Field** on your phone; you can **install** FiberCore as an app ("Install" or "Add to Home Screen"). Search by serial or customer, or **Scan label** with the camera. The ONU screen shows a large Rx reading that refreshes every 15 seconds; **Read again now** takes a fresh reading from the OLT and shows the change ("2.3 dB better") after you clean a connector. **Save my location for this ONU** puts it on the map. **Directions**, **Reboot**, the fibre path and full details are one tap away.

---

## 5. Stock

**Stock** tracks equipment from the warehouse to the customer. Each item has a **timeline** of every movement.

| Tab | What you do |
|---|---|
| Items | See every item: serial-numbered (ONUs, SFPs) or counted (drop cable, connectors, closures) and where it is |
| Movements | The history of all movements |
| Warehouses, Technicians | Places stock can be (storekeepers manage them) |
| SFP modules | Optical modules reported by the OLTs |

Movements:

- **Receive** into a warehouse: a list of serial numbers (one per line) or a quantity.
- **Issue** to a technician, **Return** to a warehouse, **Transfer** between warehouses.
- **Install**, **RMA** (sent back to the supplier) and **Scrap**.

When an ONU is authorized, or an OLT reports an SFP, whose serial number is in stock, FiberCore marks the item **installed** and links it to the device automatically, with a movement in its timeline. A movement cannot be edited or deleted; a mistake is corrected with a new movement.
