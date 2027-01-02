/**
 * Open streaming 3D city building datasets (OGC 3D Tiles) mapped onto Solar Atlas worlds.
 *
 * Tokyo 23 Wards: Official MLIT Project PLATEAU (2025 textured LOD2 OGC 3D Tiles, CC BY 4.0).
 * Served directly via CORS-enabled Re:Earth CMS endpoints with zero API keys.
 */

export const CITY_3D_DATASETS = {
  earth: [
    {
      id: 'tokyo-plateau',
      name: 'Tokyo 23 Wards (Project PLATEAU)',
      attribution: 'MLIT Project PLATEAU (CC BY 4.0)',
      geoidOffsetMeters: 36.7,
      activationDistMeters: 70_000,
      wardActivationDistMeters: 32_000,
      region: [2.4358344, 0.6200006, 2.4420219, 0.6251332, 24.91, 671.87],
      wards: [
        { code: '13101', name: 'Chiyoda', url: 'https://assets.cms.plateau.reearth.io/assets/28/07d0a1-b6be-46ef-bd87-4f0683b5ef6e/13101_chiyoda-ku_pref_2025_citygml_1_op_bldg_3dtiles_13101_chiyoda-ku_lod2/tileset.json', region: [2.4387515, 0.6225417, 2.4396695, 0.6231729, 35.35, 252.18] },
        { code: '13102', name: 'Chuo', url: 'https://assets.cms.plateau.reearth.io/assets/09/83a3f6-6605-477c-84dc-a973008b5a27/13102_chuo-ku_pref_2025_citygml_1_op_bldg_3dtiles_13102_chuo-ku_lod2/tileset.json', region: [2.4392519, 0.6221448, 2.4398303, 0.6230204, 24.91, 278.19] },
        { code: '13103', name: 'Minato', url: 'https://assets.cms.plateau.reearth.io/assets/b5/b5f79e-0c6c-4fc7-adde-6522014243a2/13103_minato-ku_pref_2025_citygml_1_op_bldg_3dtiles_13103_minato-ku_lod2/tileset.json', region: [2.4383794, 0.6216659, 2.4396638, 0.6227767, 37.70, 387.11] },
        { code: '13104', name: 'Shinjuku', url: 'https://assets.cms.plateau.reearth.io/assets/bd/b65e04-6bec-44ac-9320-da09ce196d06/13104_shinjuku-ku_pref_2025_citygml_1_op_bldg_3dtiles_13104_shinjuku-ku_lod2/tileset.json', region: [2.4377588, 0.6226206, 2.4390006, 0.6236014, 53.00, 332.29] },
        { code: '13105', name: 'Bunkyo', url: 'https://assets.cms.plateau.reearth.io/assets/c6/c5c89a-859d-4dce-8e25-04e02a39b270/13105_bunkyo-ku_pref_2025_citygml_1_op_bldg_3dtiles_13105_bunkyo-ku_lod2/tileset.json', region: [2.4385269, 0.6230751, 2.4394892, 0.6237088, 38.08, 190.84] },
        { code: '13106', name: 'Taito', url: 'https://assets.cms.plateau.reearth.io/assets/75/76c6bc-df54-4bf4-a869-b513526b5bd2/13106_taito-ku_city_2025_citygml_1_op_bldg_3dtiles_lod2/tileset.json', region: [2.4393143, 0.6229996, 2.4401241, 0.6236339, 34.99, 178.90] },
        { code: '13107', name: 'Sumida', url: 'https://assets.cms.plateau.reearth.io/assets/9d/d19b09-1e4d-4315-804b-d62c0124f1e3/13107_sumida-ku_pref_2025_citygml_1_op_bldg_3dtiles_13107_sumida-ku_lod2/tileset.json', region: [2.4397909, 0.6228517, 2.4406616, 0.6238233, 33.17, 671.87] },
        { code: '13108', name: 'Koto', url: 'https://assets.cms.plateau.reearth.io/assets/80/e01efb-831d-4752-a10e-63b407ee2201/13108_koto-ku_pref_2025_citygml_1_op_bldg_3dtiles_13108_koto-ku_lod2/tileset.json', region: [2.4394497, 0.6209654, 2.4408302, 0.6232147, 35.79, 222.78] },
        { code: '13109', name: 'Shinagawa', url: 'https://assets.cms.plateau.reearth.io/assets/e3/6b15f6-43f5-442f-abb8-dea27f5b16c3/13109_shinagawa-ku_pref_2025_citygml_1_op_bldg_3dtiles_13109_shinagawa-ku_lod2/tileset.json', region: [2.4381419, 0.6210766, 2.4395087, 0.6220624, 37.73, 210.11] },
        { code: '13110', name: 'Meguro', url: 'https://assets.cms.plateau.reearth.io/assets/66/f1f857-965f-4850-827e-4d7aae84d879/13110_meguro-ku_pref_2025_citygml_1_op_bldg_3dtiles_13110_meguro-ku_lod2/tileset.json', region: [2.4375562, 0.6213482, 2.4385343, 0.6224554, 39.34, 208.66] },
        { code: '13111', name: 'Ota', url: 'https://assets.cms.plateau.reearth.io/assets/a9/ea2016-3ecc-4dc4-84f8-488b13f2816b/13111_ota-ku_pref_2025_citygml_1_op_bldg_3dtiles_13111_ota-ku_lod2/tileset.json', region: [2.4374026, 0.6200006, 2.4404139, 0.6215658, 36.54, 156.00] },
        { code: '13112', name: 'Setagaya', url: 'https://assets.cms.plateau.reearth.io/assets/bc/1c2533-8fb5-4b1b-a6fc-37caa55b3f53/13112_setagaya-ku_pref_2025_citygml_1_op_bldg_3dtiles_13112_setagaya-ku_lod2/tileset.json', region: [2.4361746, 0.6211954, 2.4379892, 0.6227831, 42.66, 201.41] },
        { code: '13113', name: 'Shibuya', url: 'https://assets.cms.plateau.reearth.io/assets/16/b016d3-42ef-4428-ad99-d229310b39fd/13113_shibuya-ku_pref_2025_citygml_1_op_bldg_3dtiles_13113_shibuya-ku_lod2/tileset.json', region: [2.4375513, 0.6220571, 2.4386398, 0.6229449, 48.99, 316.83] },
        { code: '13114', name: 'Nakano', url: 'https://assets.cms.plateau.reearth.io/assets/69/c68a38-eae5-4a70-b981-497109b3e7f7/13114_nakano-ku_pref_2025_citygml_1_op_bldg_3dtiles_13114_nakano-ku_lod2/tileset.json', region: [2.4369034, 0.6226743, 2.4381221, 0.6237025, 57.31, 217.84] },
        { code: '13115', name: 'Suginami', url: 'https://assets.cms.plateau.reearth.io/assets/df/8baea0-cf08-472e-a3fe-ae42aa939560/13115_suginami-ku_city_2025_citygml_1_op_bldg_3dtiles_13115_suginami-ku_lod2/tileset.json', region: [2.4362207, 0.6224877, 2.4376582, 0.6236139, 69.80, 172.55] },
        { code: '13116', name: 'Toshima', url: 'https://assets.cms.plateau.reearth.io/assets/a6/85dfbe-994a-4da4-90fc-ec7f4661d469/13116_toshima-ku_pref_2025_citygml_1_op_bldg_3dtiles_13116_toshima-ku_lod2/tileset.json', region: [2.4378353, 0.6232995, 2.4391435, 0.6238842, 49.32, 323.76] },
        { code: '13117', name: 'Kita', url: 'https://assets.cms.plateau.reearth.io/assets/fc/e0156d-7dbe-45a0-a379-0d62ae2348d8/13117_kita-ku_pref_2025_citygml_1_op_bldg_3dtiles_13117_kita-ku_lod2/tileset.json', region: [2.4380413, 0.6236366, 2.4394583, 0.6247486, 37.66, 158.61] },
        { code: '13118', name: 'Arakawa', url: 'https://assets.cms.plateau.reearth.io/assets/0f/762e7a-da56-427d-827b-2c9dfc29edab/13118_arakawa-ku_pref_2025_citygml_1_op_bldg_3dtiles_13118_arakawa-ku_lod2/tileset.json', region: [2.4390891, 0.6235155, 2.4402050, 0.6240286, 36.70, 195.25] },
        { code: '13119', name: 'Itabashi', url: 'https://assets.cms.plateau.reearth.io/assets/17/6b90ce-370e-4787-9c83-4c7905d0d82a/13119_itabashi-ku_pref_2025_citygml_1_op_bldg_3dtiles_13119_itabashi-ku_lod2/tileset.json', region: [2.4369078, 0.6237081, 2.4386220, 0.6248194, 38.49, 170.95] },
        { code: '13120', name: 'Nerima', url: 'https://assets.cms.plateau.reearth.io/assets/1b/b26cf7-16e5-41a8-8867-7e4cccbb9d10/13120_nerima-ku_pref_2025_citygml_1_op_bldg_3dtiles_13120_nerima-ku_lod2/tileset.json', region: [2.4358344, 0.6232892, 2.4378954, 0.6244784, 70.27, 193.46] },
        { code: '13121', name: 'Adachi', url: 'https://assets.cms.plateau.reearth.io/assets/07/090a83-e971-41f3-afee-9bddaa166c29/13121_adachi-ku_pref_2025_citygml_1_op_bldg_3dtiles_13121_adachi-ku_lod2/tileset.json', region: [2.4388651, 0.6237673, 2.4409783, 0.6251332, 36.23, 147.93] },
        { code: '13122', name: 'Katsushika', url: 'https://assets.cms.plateau.reearth.io/assets/75/8a1ab9-084d-4d29-9ac9-3591a73267c8/13122_katsushika-ku_pref_2025_citygml_1_op_bldg_3dtiles_13122_katsushika-ku_lod2/tileset.json', region: [2.4402040, 0.6232962, 2.4415507, 0.6247691, 32.53, 177.42] },
        { code: '13123', name: 'Edogawa', url: 'https://assets.cms.plateau.reearth.io/assets/ab/8f247e-adad-49c8-8ead-038bf23c8f00/13123_edogawa-ku_pref_2025_citygml_1_op_bldg_3dtiles_13123_edogawa-ku_lod2/tileset.json', region: [2.4405588, 0.6219994, 2.4420219, 0.6239646, 35.03, 150.99] },
      ],
    },
  ],
};
