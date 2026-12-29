"""Create a local XYZ relief pyramid from the north-up WGS84 Jincheng DEM."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates, gaussian_filter

DEST = Path(__file__).parent / 'dem_tiles'
ZMAX = 12
SIZE = 256
stops = [0, 300, 600, 900, 1200, 1500, 1800, 2200, 2600]
# Muted valley greens, pale loess slopes and ivory crests (sRGB).
palette = ['91b5ad','aac5b4','c2d2b9','d7dbc3','e5dfc7','e0d1b7','d6c3aa','e9dfce','faf8f1']
colors = np.array([list(bytes.fromhex(c)) for c in palette])

def relief(a, px):
    # NW key light with diffuse fill. Combine fine slopes and broader ridges.
    def slope(radius):
        gy,gx=np.gradient(gaussian_filter(a,radius),px)
        return (gx+gy)/np.sqrt(2*(1+gx*gx+gy*gy))
    light=np.tanh(2.6*(.56*slope(.85)+.44*slope(4)))
    rgb=np.stack([np.interp(a,stops,c) for c in colors.T],axis=-1)
    # Cool, bounded shadows and soft highlights preserve elevation tints.
    return rgb + np.minimum(light,0)[...,None]*[73,66,53] + np.maximum(light,0)[...,None]*[41,40,38]

def tile_path(z,x,y):
    return DEST / str(z) / str(x) / f'{y}.webp'

def save(im,z,x,y):
    path=tile_path(z,x,y)
    path.parent.mkdir(parents=True,exist_ok=True)
    im.save(path,quality=88,method=3)

def main(path):
    with Image.open(path) as src:
        tags=src.tag_v2
        assert 4326 in tags[34735] and src.mode=='F'
        dx,dy,_=tags[33550]
        _,_,_,west,north,_=tags[33922]
        dem=np.asarray(src)
    h,w=dem.shape
    assert np.isfinite(dem).all() and dem.min()>=0 and dem.max()<2600
    east,south=west+w*dx,north-h*dy
    n=2**ZMAX
    col=lambda lon:int((lon+180)/360*n)
    row=lambda lat:int((1-np.arcsinh(np.tan(np.radians(lat)))/np.pi)*n/2)
    x0,x1=col(west),col(east)
    y0,y1=row(north),row(south)
    xs=np.arange(x0*SIZE,(x1+1)*SIZE)+.5
    u=((xs/(n*SIZE)*360-180-west)/dx-.5).astype('f')
    px=40075016.686*np.cos(np.deg2rad((north+south)/2))/(n*SIZE)
    pad=18
    for y in range(y0,y1+1):
        ys=np.arange(y*SIZE-pad,(y+1)*SIZE+pad)+.5
        v=((north-np.degrees(np.arctan(np.sinh(np.pi*(1-2*ys/(n*SIZE))))))/dy-.5).astype('f')
        a=map_coordinates(dem,np.broadcast_arrays(v[:,None],u[None,:]),order=1,mode='nearest')
        rgb=relief(a,px)[pad:-pad]
        valid=(u>=-.5)&(u<w-.5)&(v[pad:-pad,None]>=-.5)&(v[pad:-pad,None]<h-.5)
        strip=Image.fromarray(rgb.clip(0,255).astype('uint8'))
        strip.putalpha(Image.fromarray(valid.astype('uint8')*255))
        for x in range(x0,x1+1):
            left=(x-x0)*SIZE
            save(strip.crop((left,0,left+SIZE,SIZE)),ZMAX,x,y)
    for z in range(ZMAX-1,1,-1):
        x0,x1,y0,y1=x0//2,x1//2,y0//2,y1//2
        for x in range(x0,x1+1):
            for y in range(y0,y1+1):
                block=Image.new('RGBA',(512,512))
                for i in range(2):
                    for j in range(2):
                        p=tile_path(z+1,x*2+i,y*2+j)
                        if p.exists():
                            with Image.open(p) as part:block.paste(part,(256*i,256*j))
                save(block.resize((256,256),Image.Resampling.LANCZOS),z,x,y)
    print('bounds',south,west,north,east,'tiles',len(list(DEST.rglob('*.webp'))))

if __name__=='__main__':
    main(sys.argv[1])
