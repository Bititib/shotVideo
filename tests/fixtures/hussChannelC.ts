// HUSS public capability contract, checked 2026-12-03.
export const channelC = {
 model:'bb-2.5-301010-渠道C', duration:{min:4,max:30,default:30},
 resolutions:['480p','720p','1080p'],ratios:['16:9','9:16','1:1','4:3','3:4','21:9'],
 reference_limits:{images:30,videos:10,audios:10,total:50},
 requirements:{min_images:1},reference_transport:'public_https_url'
};
