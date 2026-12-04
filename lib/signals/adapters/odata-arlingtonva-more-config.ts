/**
 * Round 48: ids, places and candidate API paths and columns of the two new Arlington County, VA feeds (odata-arlingtonva-more.ts), with no
 * import, so lib/signals/probation.ts and lib/admin/metros.ts can read them without loading the adapter. Paths and columns are [A]
 * (see the adapter); no candidate names an owner, buyer, seller or grantee column.
 */
export const ARLINGTONVA_STOPWORK_SOURCE = 'odata-arlingtonva-stop-work';
export const ARLINGTONVA_SALES_SOURCE = 'odata-arlingtonva-sales';

const PLACE = { city: 'Arlington County', state: 'VA', countyAnchor: { lat: 38.8816, lon: -77.1043 }, probation: true as const };
export const ARLINGTONVA_STOPWORK_DS = { id: ARLINGTONVA_STOPWORK_SOURCE, ...PLACE };
export const ARLINGTONVA_SALES_DS = { id: ARLINGTONVA_SALES_SOURCE, ...PLACE };

const LAT = ['latitudeCrd', 'latitude'];
const LON = ['longitudeCrd', 'longitude'];

export const ARLINGTONVA_MORE = {
  stopWork: {
    id: ARLINGTONVA_STOPWORK_SOURCE,
    paths: ['/api/Permit/StopWorkOrder', '/api/Permit/StopWorkOrderUnsafeBuildingNotice', '/api/CodeEnforcement/StopWorkOrder'],
    cols: {
      id: ['stopWorkOrderNbr', 'noticeNbr', 'caseNbr', 'permitNbr', 'recordNbr'],
      date: ['issuedDate', 'noticeDate', 'stopWorkOrderDate', 'postedDate', 'enteredDate'],
      type: ['noticeTypeName', 'noticeTypeCode', 'stopWorkOrderTypeName', 'stopWorkOrderTypeCode', 'typeName', 'typeCode'],
      address: ['streetAddressText', 'propertyStreetAddressText', 'addressText'],
      lat: LAT,
      lon: LON,
    },
    required: ['id', 'date'],
  },
  sales: {
    id: ARLINGTONVA_SALES_SOURCE,
    paths: ['/api/RealEstate/SalesHistory', '/api/RealEstate/Sales', '/api/RealEstate/PropertySaleHistory'],
    cols: {
      id: ['salesHistoryKey', 'saleKey', 'salesKey', 'realEstatePropertyCode', 'propertyKey'],
      date: ['saleDate', 'salesDate', 'saleRecordedDate'],
      price: ['saleAmt', 'salesAmt', 'salePriceAmt', 'salePrice'],
      class: ['propertyClassTypeDsc', 'propertyClassTypeName', 'propertyClassTypeCode', 'propertyClassDsc', 'saleTypeDsc'],
      address: ['propertyStreetAddressText', 'streetAddressText', 'propertyAddressText'],
      lat: LAT,
      lon: LON,
    },
    required: ['id', 'date', 'price'],
  },
} as const;
