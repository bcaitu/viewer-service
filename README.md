# Viewer service

## Overview

Web viewer where doctors review AI findings for OmniMammo examinations. The platform opens it in an iframe with a
per-doctor link; the viewer shows the images with the AI result on top, and every decision the doctor makes is saved
and can be read back by the platform.

| Modality | What the doctor sees and does |
|---|---|
| MG | four views with AI boxes, normal/abnormal per breast; accept, reject or correct each box, draw missed findings |
| US | images with AI boxes and per-image classification; same review actions |
| SM | whole slide with magnifications, overview map and micron ruler, AI tumour heatmap on top |
| CT | axial, coronal and sagittal views plus 3D, AI lymph-node segmentation, window presets (mediastinal, lung, bone, soft tissue), MIP |
| MR | three planes plus 3D with the AI lesion segmentation, slab and MIP views |

Review of each finding: real and well marked, real but wrong outline or size, not a lesion, or cannot decide.
For CT and MRI the doctor can correct the segmentation itself: brush, eraser, sphere, cut, fill between slices,
split one lesion into several, or paint a lesion the AI missed. Length and angle measurements, DICOM tags, and an
English or Russian interface are available for every modality.

Images are read from the platform's MinIO and never copied. Findings, decisions and corrected masks are kept in the
service's own Postgres, linked to the exact AI result and model version.

## Installation

```
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yml up -d --build
```

## Usage

| Call | Purpose |
|---|---|
| `POST /api/v1/studies/{id}` | register the scan and the AI result |
| `POST /api/v1/sessions` | get a viewer link for a doctor |
| `GET /api/v1/studies/{id}/reviews` | read the doctors' decisions |

Examples for every modality: `/docs`.
