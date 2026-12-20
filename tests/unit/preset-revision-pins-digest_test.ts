import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { WORKFLOW_PRESETS } from "../../packages/contracts/src/workflow-presets.ts";

const PUBLISHED_DIGEST_BY_PRESET_REVISION: Readonly<Record<string, string>> = {
  "fixed-coding@3":
    "4a63e08a69d0d7f2aefaea23a85646302f886d65c21f0fb8601d8275c9e6e1be",
  "fixed-coding-reviewed@2":
    "4d58f2ae7bf98aa4fa7a51b2e087266e0e4c6985baa785eb2bdb985e4908b4b2",
  "deliver-oneshot@21":
    "10e4a114093c0f429e4d553ef54c530911bb60bfd039bd6883316453ab4c83c6",
  "deliver-lean@21":
    "395d2b3be79f2888ab13edbfa3d270f9c84ef49d6c5b132c13225c48187aafd3",
  "deliver-full@21":
    "5ba4a559381dbfd0712de52a5040f4c7372b4cead5aea490d7a3e39b24914c34",
  "deliver-prd@21":
    "db2b1122ad822a674062cb9bc4820c4bb4cd075182fe48414f807535cda93f8f",
  "deliver-oneshot@20":
    "378257daea2221301cc0c6636e879c8e80585fb2c9bd8ac43eed229f11592af5",
  "deliver-lean@20":
    "e2beb3f3130928ffad776ef39d851fc91d68b6690715fd68db87710cd0173636",
  "deliver-full@20":
    "36328f60a324f9fbe288c20daee06461f69ed1472942489e38e4aa750928bb4e",
  "deliver-prd@20":
    "a2940f3d629f1c74161903a89747b3c0ff5be5cb31a758dcbdbb449f969fd2c2",
  "deliver-oneshot@19":
    "782b12f96824d3ebd42063f33b1e8f871cd126335661865291e80ba9c7919dc1",
  "deliver-lean@19":
    "a3887d28dbc68e0aabb9364095858abfb734274bafb981a6cea94f5830dc719d",
  "deliver-full@19":
    "8f4a8c192904cc4fd60669b9ae6b3d296965006584175270df26ebac9b20cbc8",
  "deliver-prd@19":
    "ec30fca86c6c2498e4696862236ca27b4120dcb1d2ad9bb092ea3aa0202476d2",
  "deliver-oneshot@18":
    "a04f8a588cecd0de0fae5d601839ccd2cbdc6abe8784e7e757e06ab4442b6249",
  "deliver-lean@18":
    "a3887d28dbc68e0aabb9364095858abfb734274bafb981a6cea94f5830dc719d",
  "deliver-full@18":
    "8f4a8c192904cc4fd60669b9ae6b3d296965006584175270df26ebac9b20cbc8",
  "deliver-prd@18":
    "ec30fca86c6c2498e4696862236ca27b4120dcb1d2ad9bb092ea3aa0202476d2",
  "deliver-oneshot@17":
    "55024625b03edafc2194e8425077426bbdcb86f41eeed447d63856e4dc5e5230",
  "deliver-lean@17":
    "7c1c54cb6273f1ad2643514c206b2b200d0d24d076050cd3ebbc9f0baad122ac",
  "deliver-full@17":
    "eb2efa3a0b7e1ffe399fb46b1a5c887bec102e8eff7e41e5c82fc6a916ae8da4",
  "deliver-prd@17":
    "27714dacea3d97c226daf43a43beb6093e4a5aa197ca54e054cab6ced17139a3",
  "deliver-oneshot@16":
    "3e2612af6d0e445dc4d940d071704c8a8a34d9df40b6b3f18d808e14a0a281f4",
  "deliver-lean@16":
    "0ee9d535c97fb6345cef75fe23fb2946d360fe47fe34f11814e572e08e1bb96f",
  "deliver-full@16":
    "085950c1e262fea0a2b3253292ac5d20b674418bc3a33c2939bb3cd2db898a32",
  "deliver-prd@16":
    "2479e3d548d3a4376b0db65061ea38f815420f0ca640020802be2fb68e80b631",
  "deliver-oneshot@15":
    "495c1fccaf40ed05efa4abc59edaa2292a844594479ccb331dbd04f1376d8cd7",
  "deliver-lean@15":
    "cf7268db50a4e53b7b1795fd33beac465e90469f042deb80391f34e0715dfa07",
  "deliver-full@15":
    "db28d8a6c61f62f7e8653a925e61dbb6305f26c16ac6457efa370d0db8282496",
  "deliver-prd@15":
    "30e64dc32b6dd41b370aab82ade16fba54af4dbe0cb37dcba8f26540bb0c475b",
  "deliver-oneshot@14":
    "8cd0ac68661487dc7f6ee171809e5b1c2c7b7a220466dea841ce68d37a6fb64d",
  "deliver-lean@14":
    "3cd0e0e453364c8839f0aa359dee4d18dfc0ec130503ee183c8c3d53f1527507",
  "deliver-full@14":
    "a1caeef5b6d25b82571a92ecd5bb9ec43a3663f12b4f259186aab6b5769e389d",
  "deliver-prd@14":
    "65bdc7397c22fcfbdc3cb52c905f824d94ceb820545e10fe9fe53b192013c788",
  "deliver-oneshot@13":
    "aa548609aaa15bb9a5dbd3fb43b4ade4b6855992a1656047f55047ed843b0a53",
  "deliver-lean@13":
    "4257f1d4256227a5c45dde1697ea09d6bffd08f84ca774f0dc6c764fac24958e",
  "deliver-full@13":
    "d905046873dc01dede7726502ce282a4a9f180b4a37afd5a191d26fecfcbbbae",
  "deliver-prd@13":
    "82936e77d6d9bd0fd1d96964daddf198ef22dc9996f0526fe0c0e4f42849e87a",
  "deliver-oneshot@12":
    "d9d21c602a003424b75560f635637dccf0752094eceafd2f9687c0b143b565ed",
  "deliver-lean@12":
    "5c1184246cdd519579c93688a5b063cccc50436d5c64f552dc85a7432fda8ee0",
  "deliver-full@12":
    "b0d1079710d7151c5b82c3469a9cfd6f3c3f4b1d87553ce03f9bed43b8b81b39",
  "deliver-prd@12":
    "41154b0d30c071f224c25a763fbf01ec8179060a01a77420c015bb5740bee430",
  "deliver-oneshot@11":
    "32e83f806d06cbed6f148495e9bd43861357ad36baa7b90bc35d778dff7fdb7f",
  "deliver-lean@11":
    "08fb81bbec54fe922c3fbcd8b830516ac86dbda05c8a4c92a8558a4dd3bc2238",
  "deliver-full@11":
    "a3e54edf9aef2d2f6a08eb4132349c1ebccfb08ebc57ed6149b9e231c587dcc0",
  "deliver-prd@11":
    "15737f80d1135f3ebbc19164b642bb437cc47af0fde9d6ede971bc1be6651714",
  "content-factory@4":
    "6f6bd5e023e1810e216254c4fa4b6d29a7a734069ac3f48d2e9ca7c58f78be81",
  "video-factory@2":
    "3c03160440e5bc745096a5fc6ec1118f117d4a186aa532905fc27a937498f45a",
  "deliver-oneshot@10":
    "1afc6d3aeef0a0f3dbc6c32da3aa609ca8d9ce3f0d023244fa0469ef74947e7b",
  "deliver-lean@10":
    "3c35096fdee20789ddc8c3b439e24b515bf6836f05f5a53581e565d2939214ed",
  "deliver-full@10":
    "f05cc0bc26af112ffa1313c34a4435d96a21e564278f507756af74296d335e4b",
  "deliver-prd@10":
    "60a1a08073d2fb3d0521a6f3c3e06c9b368bbd7385e326add20836870cec666f",
};

for (const preset of WORKFLOW_PRESETS) {
  test(`preset ${preset.id} revision ${preset.revision} keeps the digest it was published with`, () => {
    const published =
      PUBLISHED_DIGEST_BY_PRESET_REVISION[`${preset.id}@${preset.revision}`];
    assertEquals(
      preset.digest,
      published,
      `Preset ${preset.id} revision ${preset.revision} has digest ${preset.digest}, but that revision was published as ${
        published ?? "nothing pinned"
      }. A server keeps one version per revision and refuses a changed digest, so a changed preset needs a new revision pinned here.`,
    );
  });
}
